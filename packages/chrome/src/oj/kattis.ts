import {
    selectLanguageOption,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import {
    fetchStatusPage,
    parseBytes,
    parseMilliseconds,
    selectOptions,
    wait,
} from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

const KATTIS_STATUS: Record<number, string> = {
    1: 'New',
    2: 'Waiting for compile',
    3: 'Compiling',
    4: 'Waiting for run',
    5: 'Running',
    6: 'Judge Error',
    8: 'Compile Error',
    9: 'Run Time Error',
    10: 'Memory Limit Exceeded',
    11: 'Output Limit Exceeded',
    12: 'Time Limit Exceeded',
    13: 'Illegal Function',
    14: 'Wrong Answer',
    16: 'Accepted',
};

export class KattisAdapter implements OjAdapter {
    public readonly id = 'kattis' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'open.kattis.com' ||
            url.hostname.endsWith('.kattis.com')
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        return request.problem.url;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const select = context.document.querySelector<HTMLSelectElement>(
            '#editor_languages_list, #intro_language_select',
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
        const container = context.document.querySelector<HTMLElement>(
            '#editor-container[data-problem-name][data-submit-url]',
        );
        if (!container || container.dataset.maySubmit !== 'true') {
            throw new Error(
                'adapter_outdated: 没有找到 Kattis 官方题目提交器。',
            );
        }
        if (container.dataset.problemName !== request.problem.id) {
            throw new Error(
                'adapter_outdated: Kattis 提交器中的题目与当前任务不一致。',
            );
        }
        const language = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!language) {
            throw new Error('language_unavailable: Kattis 当前不支持此语言。');
        }
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            throw new Error('adapter_outdated: Kattis 页面提交桥接不可用。');
        }
        await context.assertCanCommit?.();
        const result = (await chrome.runtime.sendMessage({
            type: 'cph-kattis-submit-main-world',
            jobId: request.jobId,
            language: language.value,
        })) as {
            ok: boolean;
            status: number;
            submissionId?: string;
            detailUrl?: string;
            needsUserAction?: boolean;
            error?: string;
        };
        if (result.submissionId && result.detailUrl) {
            return {
                jobId: request.jobId,
                submissionId: result.submissionId,
                detailUrl: result.detailUrl,
            };
        }
        if (result.needsUserAction) {
            throw new Error(
                `needs_user_action: ${result.error ?? 'Kattis 要求完成页面验证。'}`,
            );
        }
        // A transport failure after POST is ambiguous. Let the persisted
        // attempted-job path stop safely; this adapter never repeats the POST.
        if (result.status === 0 || result.status >= 500) return null;
        throw new Error(
            `submit_failed: ${result.error ?? `Kattis 提交失败（状态码 ${result.status}）。`}`,
        );
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        const id = context.location.pathname.match(
            /^\/submissions\/(\d+)\/?$/,
        )?.[1];
        return id
            ? {
                  jobId: request.jobId,
                  submissionId: id,
                  detailUrl: `${context.location.origin}/submissions/${id}`,
              }
            : null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 600; attempt += 1) {
            try {
                const response = await fetchStatusPage(
                    `${receipt.detailUrl}?json`,
                    {
                        credentials: 'include',
                        cache: 'no-store',
                        headers: { accept: 'application/json' },
                    },
                    { maxRetries: 4 },
                );
                if (response.ok) {
                    const event = parseKattisStatusPayload(
                        await response.json(),
                        receipt,
                    );
                    if (event) {
                        const signature = JSON.stringify(event);
                        if (signature !== previous) {
                            previous = signature;
                            yield event;
                        }
                        if (event.state !== 'judging') return;
                    }
                }
            } catch {
                // Keep polling this exact confirmed submission only.
            }
            await wait(750);
        }
        throw new Error('verdict_timeout');
    }
}

export const parseKattisStatusPayload = (
    payload: unknown,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const data = payload as Record<string, unknown> | null;
    const statusId = Number(data?.status_id);
    if (!Number.isSafeInteger(statusId)) return null;
    const rowHtml = typeof data?.row_html === 'string' ? data.row_html : '';
    // row_html starts with a bare <tr>. Native DOMParser drops table rows
    // parsed outside a table context, which hides the CPU/testcase cells.
    const row = rowHtml
        ? new DOMParser().parseFromString(
              `<table><tbody>${rowHtml}</tbody></table>`,
              'text/html',
          )
        : undefined;
    const statusText =
        row
            ?.querySelector<HTMLElement>('[data-type="status"]')
            ?.textContent?.trim() ||
        KATTIS_STATUS[statusId] ||
        `Status ${statusId}`;
    const state =
        statusId <= 5
            ? ('judging' as const)
            : statusId === 16
              ? ('accepted' as const)
              : ('rejected' as const);
    const metricText = (selector: string): string => {
        const element = row?.querySelector<HTMLElement>(selector);
        return [
            element?.textContent,
            element?.getAttribute('title'),
            element?.dataset.value,
            element?.dataset.sortValue,
        ]
            .filter(Boolean)
            .join(' ');
    };
    const cpu = metricText('[data-type="cpu"]');
    const memory = metricText('[data-type="memory"]');
    const test = Number(data?.testcase_index);
    const testcaseCell = row?.querySelector<HTMLElement>(
        '[data-type="testcases"]',
    );
    // Kattis renders one icon per testcase. Its official CLI uses the same
    // row_html payload to compute the total, while testcase_index is the
    // number currently reached by the judge.
    const scopedTestTotal = testcaseCell?.querySelectorAll('i').length ?? 0;
    const rowIconTotal = Math.max(
        0,
        (rowHtml.match(/<i\b/gi)?.length ?? 0) - 1,
    );
    const testTotal = scopedTestTotal || rowIconTotal || undefined;
    const scoreMatch = statusText.match(/\(([\d.]+)\)\s*$/);
    const score = scoreMatch ? Number(scoreMatch[1]) : undefined;
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict: statusText,
        testNumber: Number.isSafeInteger(test) && test > 0 ? test : undefined,
        testTotal,
        score: Number.isFinite(score) ? score : undefined,
        timeMs: state === 'judging' ? undefined : parseMilliseconds(cpu),
        memoryBytes: state === 'judging' ? undefined : parseBytes(memory),
        detailUrl: receipt.detailUrl,
    };
};
