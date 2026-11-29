import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import { selectOptions, wait } from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

export class VirtualJudgeAdapter implements OjAdapter {
    public readonly id = 'virtualjudge' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'vjudge.net' || url.hostname === 'www.vjudge.net'
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        return new URL(`/problem/${request.problem.id}`, request.problem.url)
            .href;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const select = context.document.querySelector<HTMLSelectElement>(
            '#submitModal select[name="language"]',
        );
        const options = select ? selectOptions(select) : [];
        this.languageCache = updateLanguageCache(this.languageCache, options);
        return this.languageCache.options;
    }

    public selectLanguage = selectLanguageOption;

    public async submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        await openVirtualJudgeSubmitModal(context.document);
        const managedMethod = context.document.querySelector<HTMLInputElement>(
            '#submitModal input[name="method"][value="0"]',
        );
        if (managedMethod && !managedMethod.disabled) {
            managedMethod.click();
        }
        const languageSelect =
            context.document.querySelector<HTMLSelectElement>(
                '#submitModal select[name="language"]',
            );
        const selected = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!languageSelect || !selected) {
            throw new Error(
                'language_unavailable: VJudge 当前不支持这种语言。',
            );
        }
        languageSelect.value = selected.value;
        languageSelect.dispatchEvent(new Event('change', { bubbles: true }));
        const editor = await pageCommand(request.jobId, 'write');
        if (!editor?.ok) {
            throw new Error(
                `adapter_outdated: 无法写入 VJudge 源码编辑器（${String(editor?.error ?? '未知原因')}）。`,
            );
        }
        await pageCommand(request.jobId, 'clear');
        const submit = context.document.querySelector<HTMLElement>(
            '#submitModal #btn-submit, #submitModal button[type="submit"]',
        );
        if (!submit) {
            throw new Error(
                'adapter_outdated: 没有找到 VJudge 提交按钮（阶段=提交）。',
            );
        }
        await context.assertCanCommit?.();
        submit.click();
        for (let attempt = 0; attempt < 80; attempt += 1) {
            const receipt = await capturedVirtualJudgeReceipt(
                request,
                context.location,
            );
            if (receipt) return receipt;
            const alert = context.document.querySelector('#submit-alert');
            if (alert && alert.textContent?.trim()) {
                if (context.document.querySelector('.cf-turnstile')) {
                    throw new Error(
                        'needs_user_action: 请在 VJudge 提交窗口完成人机验证。',
                    );
                }
                throw new Error(`submit_failed: ${alert.textContent.trim()}`);
            }
            await wait(100);
        }
        return null;
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        const id = context.location.pathname.match(/^\/solution\/(\d+)/)?.[1];
        return id
            ? {
                  jobId: request.jobId,
                  submissionId: id,
                  detailUrl: `${context.location.origin}/solution/${id}`,
              }
            : null;
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const receipt =
                this.findReceipt(request, context) ??
                (await capturedVirtualJudgeReceipt(request, context.location));
            if (receipt) return receipt;
            await wait(250);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 600; attempt += 1) {
            const capture = await pageCommand(receipt.jobId, 'read');
            let payload = (
                capture?.results as
                    Record<string, Record<string, unknown>> | undefined
            )?.[receipt.submissionId];
            if (!payload) {
                try {
                    const response = await fetch(
                        `${context.location.origin}/solution/data/${receipt.submissionId}`,
                        {
                            method: 'POST',
                            credentials: 'include',
                            headers: {
                                'Content-Type':
                                    'application/x-www-form-urlencoded; charset=UTF-8',
                                'X-Requested-With': 'XMLHttpRequest',
                            },
                            body: 'showCode=false',
                        },
                    );
                    if (response.ok) payload = await response.json();
                } catch {
                    // The page's own polling response remains the primary path.
                }
            }
            const event = parseVirtualJudgePayload(payload, receipt);
            if (event) {
                const signature = JSON.stringify(event);
                if (signature !== previous) {
                    previous = signature;
                    yield event;
                }
                if (event.state !== 'judging') return;
            }
            await wait(1000);
        }
        throw new Error('verdict_timeout');
    }
}

const normalizedText = (element: Element): string =>
    element.textContent?.replace(/\s+/g, ' ').trim() ?? '';

const openVirtualJudgeSubmitModal = async (
    document: Document,
): Promise<void> => {
    if (
        document.querySelector(
            '#submitModal.show, #submitModal[style*="display: block"]',
        )
    ) {
        return;
    }
    for (let attempt = 0; attempt < 60; attempt += 1) {
        const trigger = Array.from(
            document.querySelectorAll<HTMLElement>('button, a'),
        ).find(
            (element) =>
                !element.closest('#submitModal') &&
                /^(submit|提交|提交代码|submit solution)$/i.test(
                    normalizedText(element),
                ),
        );
        if (trigger) {
            trigger.click();
            break;
        }
        await wait(250);
    }
    for (let attempt = 0; attempt < 80; attempt += 1) {
        if (
            document.querySelector(
                '#submitModal select[name="language"], #submit-form select[name="language"]',
            )
        ) {
            return;
        }
        await wait(100);
    }
    throw new Error(
        'adapter_outdated: VJudge 提交窗口没有打开（阶段=打开窗口）。',
    );
};

const pageCommand = async (
    jobId: string,
    action: 'write' | 'clear' | 'read',
): Promise<Record<string, unknown> | undefined> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        return action === 'write' ? { ok: true } : undefined;
    }
    const type =
        action === 'write'
            ? 'cph-oj-write-editor'
            : action === 'clear'
              ? 'cph-oj-capture-clear'
              : 'cph-oj-capture-read';
    return chrome.runtime.sendMessage({ type, jobId }).catch(() => undefined);
};

const capturedVirtualJudgeReceipt = async (
    request: SubmissionRequest,
    location: Location,
): Promise<SubmissionReceipt | null> => {
    const capture = await pageCommand(request.jobId, 'read');
    const id = String(
        (capture?.receipt as { submissionId?: string } | undefined)
            ?.submissionId ?? '',
    );
    return /^\d+$/.test(id)
        ? {
              jobId: request.jobId,
              submissionId: id,
              detailUrl: `${location.origin}/solution/${id}`,
          }
        : null;
};

export const parseVirtualJudgePayload = (
    payload: Record<string, unknown> | undefined,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    if (!payload) return null;
    const verdict = String(payload.status ?? 'Pending').trim();
    const processing =
        Boolean(payload.processing) || normalizeVerdict(verdict) === 'judging';
    const normalized = normalizeVerdict(verdict);
    const numeric = (value: unknown): number | undefined => {
        if (value === null || value === undefined || value === '') {
            return undefined;
        }
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    };
    const runtime = numeric(payload.runtime);
    const memory = numeric(payload.memory);
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state: processing
            ? 'judging'
            : normalized === 'accepted'
              ? 'accepted'
              : 'rejected',
        submissionId: receipt.submissionId,
        verdict,
        timeMs: !processing ? runtime : undefined,
        memoryBytes:
            !processing && memory !== undefined ? memory * 1024 : undefined,
        detailUrl: receipt.detailUrl,
    };
};
