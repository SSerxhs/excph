import {
    isFreshSubmissionRequest,
    UNATTEMPTED_SUBMISSION_WINDOW_MS,
    type SubmissionRequest,
} from '@cph/protocol';
import {
    pageExplicitUserAction,
    pageNeedsUserAction,
    pageSubmissionFailure,
    wait,
} from './oj/dom';
import { getAdapter } from './oj';
import { trackReceipt } from './receiptTracking';
import { waitForPageChallenge } from './challengeWait';
import type { SubmissionReceipt } from './oj/types';

type ContentMessage = {
    type: 'cph-submit-job';
    request: SubmissionRequest;
    attemptedAt?: string;
    receipt?: SubmissionReceipt;
};

const waitForAutomaticCloudflare = async (): Promise<string | null> => {
    const action = pageExplicitUserAction(document);
    if (!action?.includes('Cloudflare') && !action?.includes('Cerberus'))
        return action;
    // This path runs only after the one permitted submit action. Wait to
    // classify an ambiguous result; it cannot trigger another submission.
    return waitForPageChallenge({
        readAction: () => pageExplicitUserAction(document),
        wait,
    });
};

const challengeSummary = (): string => {
    const responses = Array.from(
        document.querySelectorAll<HTMLInputElement>(
            'input[name="cf-turnstile-response"]',
        ),
    );
    return [
        `challengePage=${Boolean(document.querySelector('#challenge-running, #challenge-stage'))}`,
        `widgets=${document.querySelectorAll('.cf-turnstile, .cf-challenge, iframe[src*="challenges.cloudflare.com"]').length}`,
        `responseFields=${responses.length}`,
        `completedResponses=${responses.filter((input) => input.value.trim()).length}`,
        `forms=${document.forms.length}`,
    ].join(';');
};

const run = async (
    request: SubmissionRequest,
    attemptedAt?: string,
    confirmedReceipt?: SubmissionReceipt,
): Promise<void> => {
    const diagnostic = (stage: string, detail?: string): void => {
        void chrome.runtime.sendMessage({
            type: 'cph-submit-diagnostic',
            jobId: request.jobId,
            stage,
            detail,
        });
    };
    const diagnosticAndWait = async (
        stage: string,
        detail?: string,
    ): Promise<void> => {
        await chrome.runtime.sendMessage({
            type: 'cph-submit-diagnostic',
            jobId: request.jobId,
            stage,
            detail,
        });
    };
    const waitForPreSubmitChallenge = async (): Promise<string | null> => {
        let action = pageNeedsUserAction(document);
        if (!action || !/Cloudflare|Cerberus/.test(action)) return action;
        diagnostic('challenge_wait_started', challengeSummary());
        action = await waitForPageChallenge({
            readAction: () => pageExplicitUserAction(document),
            wait,
            automaticWaitMs: Math.max(
                0,
                Date.parse(request.createdAt) +
                    UNATTEMPTED_SUBMISSION_WINDOW_MS -
                    Date.now(),
            ),
        });
        action ??= pageNeedsUserAction(document);
        if (!action) diagnostic('challenge_cleared', challengeSummary());
        return action;
    };
    diagnostic(
        'content_run',
        `page=${location.origin}${location.pathname};readyState=${document.readyState};attempted=${Boolean(attemptedAt)};title=${document.title.slice(0, 200)}`,
    );
    if (request.oj === 'luogu') {
        report(request.jobId, 'failed', {
            error: {
                code: 'submission_disabled',
                message:
                    '洛谷直接提交功能当前已禁用；题目抓取和本地评测仍可使用。',
                retryable: false,
            },
        });
        return;
    }
    const adapter = getAdapter(request.oj);
    let reservedAttemptAt = attemptedAt;
    const context = {
        document,
        location,
        diagnostic,
        assertCanCommit: async (): Promise<void> => {
            const blockingAction = await waitForPreSubmitChallenge();
            if (blockingAction) {
                throw new Error(
                    `needs_user_action: ${blockingAction} 提交等待已结束，请在 VS Code 中重新提交。`,
                );
            }
            if (
                !reservedAttemptAt ||
                !isFreshSubmissionRequest(request.createdAt)
            ) {
                throw new Error(
                    'submission_window_expired: 提交准备超过 30 秒，请重新触发提交。',
                );
            }
            const authorization = await chrome.runtime.sendMessage({
                type: 'cph-submit-authorize',
                jobId: request.jobId,
                attemptedAt: reservedAttemptAt,
            });
            if (!authorization?.ok) {
                throw new Error(
                    'job_cancelled: 提交任务已取消或中断，请重新触发提交。',
                );
            }
            const actionAfterAuthorization = await waitForPreSubmitChallenge();
            if (actionAfterAuthorization) {
                throw new Error(
                    `needs_user_action: ${actionAfterAuthorization} 提交等待已结束，请在 VS Code 中重新提交。`,
                );
            }
            if (!isFreshSubmissionRequest(request.createdAt)) {
                throw new Error(
                    'submission_window_expired: 提交准备超过 30 秒，请重新触发提交。',
                );
            }
        },
    };
    if (!adapter.matches(new URL(location.href))) {
        diagnostic(
            'adapter_mismatch',
            `adapter=${adapter.id};page=${location.origin}${location.pathname}`,
        );
        report(request.jobId, 'failed', {
            error: {
                code: 'wrong_page',
                message: '提交标签页跳转到了其他页面。',
                retryable: true,
            },
        });
        return;
    }
    await diagnosticAndWait('adapter_matched', `adapter=${adapter.id}`);
    // Luogu submits through an AJAX request in the original content-script
    // instance. Chrome can deliver another ready notification while that
    // request is still being verified. Do not let the duplicate runner emit a
    // generic missing-ID failure before the owner reports its exact result.
    // Once Submit was clicked, page-level login/challenge text is no longer
    // evidence that the submission failed. First recover the exact receipt;
    // this also prevents a challenge or 429 page from masking a real submit.
    let receipt = confirmedReceipt ?? adapter.findReceipt(request, context);
    diagnostic(
        'direct_receipt',
        receipt
            ? `submissionId=${receipt.submissionId};detail=${new URL(receipt.detailUrl).pathname}`
            : 'not_found',
    );
    if (!receipt && attemptedAt) {
        const failure = pageSubmissionFailure(document);
        if (failure?.code === 'invalid_source_length') {
            report(request.jobId, 'failed', { error: failure });
            return;
        }
    }
    if (!receipt && attemptedAt && adapter.recoverReceipt) {
        diagnostic('receipt_recovery_started', `attemptedAt=${attemptedAt}`);
        try {
            receipt = await adapter.recoverReceipt(
                request,
                context,
                attemptedAt,
            );
            diagnostic(
                'receipt_recovery_finished',
                receipt ? `submissionId=${receipt.submissionId}` : 'not_found',
            );
        } catch (error) {
            diagnostic(
                'receipt_recovery_error',
                error instanceof Error ? error.message : String(error),
            );
            // Fall through to the safe ambiguous-result state. Never resubmit.
        }
    }
    if (receipt) {
        diagnostic(
            'tracking_started',
            `submissionId=${receipt.submissionId};detail=${new URL(receipt.detailUrl).pathname}`,
        );
        if (
            (request.oj === 'qoj' || request.oj === 'pta') &&
            new URL(location.href).pathname !==
                new URL(receipt.detailUrl).pathname
        ) {
            // Persist the confirmed receipt before replacing the page. Chrome
            // may report the superseded navigation as ERR_ABORTED, but this
            // submission must already be owned and non-repeatable by then.
            report(request.jobId, 'submitted', {
                submissionId: receipt.submissionId,
                detailUrl: receipt.detailUrl,
            });
            await wait(100);
            location.replace(receipt.detailUrl);
            return;
        }
        await trackReceipt(adapter, receipt, context, report);
        return;
    }

    if (attemptedAt) {
        // Receipt recovery always runs first. Only a structural login or
        // Cloudflare/Turnstile gate may replace the safe ambiguous state; broad
        // page text is intentionally ignored here to avoid false positives.
        const blockingAction = await waitForAutomaticCloudflare();
        if (blockingAction) {
            diagnostic('post_submit_blocked', blockingAction);
            report(request.jobId, 'needs_user_action', {
                error: {
                    code: 'user_action_required',
                    message: blockingAction,
                    retryable: true,
                },
            });
            return;
        }
    }

    if (attemptedAt) {
        const failure = pageSubmissionFailure(document);
        diagnostic(
            'ambiguous_submit_result',
            `page=${location.origin}${location.pathname};failure=${failure?.code ?? 'none'};forms=${document.forms.length}`,
        );
        report(request.jobId, 'needs_user_action', {
            error: {
                code: 'ambiguous_submit_result',
                message:
                    'exCPH 已触发网页提交操作，但无法确认请求是否成功送达，也没有取得评测记录编号。为避免自动重复提交，本次任务已停止。',
                retryable: false,
            },
        });
        return;
    }

    const userAction = await waitForPreSubmitChallenge();
    if (userAction) {
        report(request.jobId, 'needs_user_action', {
            error: {
                code: 'user_action_required',
                message: `${userAction} 提交等待已结束，请在 VS Code 中重新提交。`,
                retryable: true,
            },
        });
        return;
    }
    if (!isFreshSubmissionRequest(request.createdAt)) {
        report(request.jobId, 'needs_user_action', {
            error: {
                code: 'submission_window_expired',
                message:
                    '提交页面等待过久，本任务不会自动提交。请确认页面和网络状态后，在 VS Code 中重新提交。',
                retryable: true,
            },
        });
        return;
    }
    const submissionFailure = pageSubmissionFailure(document);
    if (submissionFailure) {
        report(
            request.jobId,
            submissionFailure.userAction ? 'needs_user_action' : 'failed',
            { error: submissionFailure },
        );
        return;
    }
    if (adapter.preflight) {
        diagnostic('adapter_preflight_started', `adapter=${adapter.id}`);
        const adapterFailure = await adapter.preflight(request, context);
        diagnostic(
            adapterFailure
                ? 'adapter_preflight_failed'
                : 'adapter_preflight_finished',
            adapterFailure
                ? `adapter=${adapter.id};code=${adapterFailure.code}`
                : `adapter=${adapter.id}`,
        );
        if (adapterFailure) {
            report(
                request.jobId,
                adapterFailure.userAction ? 'needs_user_action' : 'failed',
                { error: adapterFailure },
            );
            return;
        }
    }

    try {
        await diagnosticAndWait('attempt_reservation_requested');
        const attempt = await chrome.runtime.sendMessage({
            type: 'cph-submit-attempting',
            jobId: request.jobId,
        });
        // Another load/ready notification already owns the one allowed click.
        // Its navigation (or the next completed-page dispatch) will recover
        // the receipt, so this duplicate runner must stay silent.
        if (attempt?.alreadyAttempted) return;
        if (!attempt?.ok)
            throw new Error(
                'job_cancelled: 提交任务已失效',
            );
        reservedAttemptAt = attempt.attemptedAt;
        diagnostic(
            'attempt_reserved',
            `attemptedAt=${attempt.attemptedAt};page=${location.origin}${location.pathname}`,
        );
        const authorization = await chrome.runtime.sendMessage({
            type: 'cph-submit-authorize',
            jobId: request.jobId,
            attemptedAt: attempt.attemptedAt,
        });
        if (!authorization?.ok)
            throw new Error(
                'job_cancelled: VS Code 已停止跟踪此次提交',
            );
        await diagnosticAndWait(
            'adapter_submit_started',
            `adapter=${adapter.id}`,
        );
        if (!isFreshSubmissionRequest(request.createdAt)) {
            report(request.jobId, 'failed', {
                error: {
                    code: 'submission_window_expired',
                    message:
                        '提交准备超过 30 秒，本次任务已停止；请重新触发提交。',
                    retryable: true,
                },
            });
            return;
        }
        const immediateReceipt = await adapter.submit(request, context);
        await diagnosticAndWait(
            'adapter_submit_returned',
            immediateReceipt
                ? `submissionId=${immediateReceipt.submissionId}`
                : 'navigation_or_async_receipt_expected',
        );
        if (immediateReceipt) {
            if (
                (request.oj === 'qoj' || request.oj === 'pta') &&
                new URL(location.href).pathname !==
                    new URL(immediateReceipt.detailUrl).pathname
            ) {
                // These SPAs submit without navigating. Persist the confirmed
                // receipt first, then move this backend-owned tab to the exact
                // record so its own API supplies the internal exam id.
                report(request.jobId, 'submitted', {
                    submissionId: immediateReceipt.submissionId,
                    detailUrl: immediateReceipt.detailUrl,
                });
                await wait(100);
                location.replace(immediateReceipt.detailUrl);
                return;
            }
            await trackReceipt(adapter, immediateReceipt, context, report);
            return;
        }
        await wait(1000);
        diagnostic(
            'post_submit_same_context',
            `page=${location.origin}${location.pathname};readyState=${document.readyState}`,
        );
        // Navigation normally destroys this script. For an AJAX-driven form,
        // inspect the updated page once, while retaining the persisted attempt
        // marker so this path can never click Submit twice.
        await run(request, attempt.attemptedAt);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        diagnostic('submit_exception', message);
        if (message.startsWith('needs_user_action:')) {
            report(request.jobId, 'needs_user_action', {
                error: {
                    code: 'user_action_required',
                    message: message.split(':').slice(1).join(':').trim(),
                    retryable: true,
                },
            });
        } else {
            const [code, ...detail] = message.split(':');
            report(request.jobId, 'failed', {
                error: {
                    code: code || 'submit_failed',
                    message: detail.join(':').trim() || message,
                    retryable: code === 'adapter_outdated',
                },
            });
        }
    }
};

const report = (
    jobId: string,
    state: string,
    detail: Record<string, unknown> = {},
): void => {
    chrome.runtime.sendMessage({
        type: 'cph-submit-event',
        event: { jobId, state, ...detail },
    });
};

const runningJobs = new Set<string>();
chrome.runtime.onMessage.addListener((message: ContentMessage) => {
    if (
        message.type === 'cph-submit-job' &&
        !runningJobs.has(message.request.jobId)
    ) {
        runningJobs.add(message.request.jobId);
        void run(message.request, message.attemptedAt, message.receipt).finally(
            () => runningJobs.delete(message.request.jobId),
        );
    }
});

void chrome.runtime.sendMessage({ type: 'cph-submit-content-ready' });
