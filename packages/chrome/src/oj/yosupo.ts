import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import { fetchStatusPage, wait } from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

export const YOSUPO_API_ORIGIN = 'https://v3.api.judge.yosupo.jp';

type YosupoLanguage = { id?: unknown; name?: unknown; version?: unknown };
type YosupoOverview = {
    id?: unknown;
    problem_name?: unknown;
    lang?: unknown;
    status?: unknown;
    time?: unknown;
    memory?: unknown;
    submission_time?: unknown;
};

export class YosupoAdapter implements OjAdapter {
    public readonly id = 'yosupo' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return url.hostname === 'judge.yosupo.jp';
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        return `https://judge.yosupo.jp/problem/${encodeURIComponent(request.problem.id)}`;
    }

    public async loadLanguages(): Promise<LanguageOption[]> {
        const response = await fetchStatusPage(`${YOSUPO_API_ORIGIN}/langs`, {
            cache: 'no-store',
        });
        if (!response.ok)
            throw new Error(`language_list_http_${response.status}`);
        const payload = (await response.json()) as { langs?: YosupoLanguage[] };
        const options = (payload.langs ?? []).flatMap((language) => {
            const value =
                typeof language.id === 'string' ? language.id.trim() : '';
            const name =
                typeof language.name === 'string' ? language.name.trim() : '';
            const version =
                typeof language.version === 'string'
                    ? language.version.trim()
                    : '';
            return value && name
                ? [{ value, label: `${name} ${version}`.trim() }]
                : [];
        });
        this.languageCache = updateLanguageCache(this.languageCache, options);
        return this.languageCache.options;
    }

    public selectLanguage = selectLanguageOption;

    public async submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        const language = this.selectLanguage(
            request.language,
            await this.loadLanguages(),
            request.languagePreferences,
        );
        if (!language) {
            throw new Error(
                'language_unavailable: Library Checker 当前不支持此语言。',
            );
        }
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            throw new Error(
                'adapter_outdated: Library Checker 页面提交桥接不可用。',
            );
        }
        await context.assertCanCommit?.();
        const result = (await chrome.runtime.sendMessage({
            type: 'cph-yosupo-submit-main-world',
            jobId: request.jobId,
            language: language.value,
        })) as {
            ok: boolean;
            status: number;
            submissionId?: string;
            needsUserAction?: boolean;
            error?: string;
        };
        if (result.submissionId) {
            return receipt(request.jobId, result.submissionId);
        }
        if (result.needsUserAction) {
            throw new Error(
                `needs_user_action: ${result.error ?? 'Library Checker 要求完成页面验证。'}`,
            );
        }
        // No HTTP response (or an upstream 5xx) is ambiguous: the API may
        // already have accepted the source. Return without a receipt so the
        // shared attempted-job path searches recent submissions by exact
        // problem/language/time/source hash instead of ever posting again.
        if (result.status === 0 || result.status >= 500) return null;
        if (!result.ok) {
            throw new Error(
                `submit_failed: ${result.error ?? `Library Checker 提交失败（状态码 ${result.status}）。`}`,
            );
        }
        throw new Error(
            'adapter_outdated: Library Checker 成功响应中没有评测记录编号。',
        );
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        const id = context.location.pathname.match(
            /^\/submission\/(\d+)\/?$/,
        )?.[1];
        return id ? receipt(request.jobId, id) : null;
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        _context: SubmitContext,
        attemptedAt: string,
    ): Promise<SubmissionReceipt | null> {
        for (let attempt = 0; attempt < 10; attempt += 1) {
            const recovered = await recoverYosupoReceiptOnce(
                request,
                attemptedAt,
            );
            if (recovered) return recovered;
            if (attempt + 1 < 10) await wait(1000);
        }
        return null;
    }

    public async *observe(
        receiptValue: SubmissionReceipt,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 600; attempt += 1) {
            try {
                const response = await fetchStatusPage(
                    `${YOSUPO_API_ORIGIN}/submissions/${receiptValue.submissionId}`,
                    { cache: 'no-store' },
                    { maxRetries: 4 },
                );
                if (response.ok) {
                    const event = parseYosupoStatusPayload(
                        await response.json(),
                        receiptValue,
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
                // A confirmed submission remains valid through a transient API
                // outage. Only this exact ID is retried; the source is never
                // submitted again from the observation path.
            }
            await wait(1000);
        }
        throw new Error('verdict_timeout');
    }
}

const receipt = (jobId: string, submissionId: string): SubmissionReceipt => ({
    jobId,
    submissionId,
    detailUrl: `https://judge.yosupo.jp/submission/${submissionId}`,
});

export const parseYosupoStatusPayload = (
    payload: unknown,
    receiptValue: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const overview = (payload as { overview?: YosupoOverview } | null)
        ?.overview;
    if (!overview) return null;
    const status =
        typeof overview.status === 'string' ? overview.status.trim() : '';
    if (!status) return null;
    // The current v3 API uses a literal dash before the judge assigns a
    // concrete status. Treating it as a rejection finalized the job early and
    // hid the later WA/TLE/etc. response behind the generic REJ label.
    const state =
        status === '-' || /^\d+\s*\/\s*\d+$/.test(status)
            ? 'judging'
            : normalizeVerdict(status);
    const progress = status.match(/^(\d+)\s*\/\s*(\d+)$/);
    const seconds = Number(overview.time);
    const memory = Number(overview.memory);
    return {
        protocolVersion: 1,
        jobId: receiptValue.jobId,
        state,
        submissionId: receiptValue.submissionId,
        verdict: status,
        testNumber: progress ? Number(progress[1]) : undefined,
        testTotal: progress ? Number(progress[2]) : undefined,
        timeMs:
            state !== 'judging' && Number.isFinite(seconds) && seconds >= 0
                ? Math.round(seconds * 1000)
                : undefined,
        memoryBytes:
            state !== 'judging' && Number.isFinite(memory) && memory >= 0
                ? memory
                : undefined,
        detailUrl: receiptValue.detailUrl,
    };
};

export const recoverYosupoReceiptOnce = async (
    request: SubmissionRequest,
    attemptedAt: string,
): Promise<SubmissionReceipt | null> => {
    const params = new URLSearchParams({
        problem: request.problem.id,
        order: '-id',
        limit: '20',
    });
    const response = await fetchStatusPage(
        `${YOSUPO_API_ORIGIN}/submissions?${params}`,
        { cache: 'no-store' },
        { maxRetries: 2 },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as {
        submissions?: YosupoOverview[];
    };
    const attemptedAtMs = Date.parse(attemptedAt);
    const candidates = (payload.submissions ?? []).filter((entry) => {
        const id = Number(entry.id);
        if (!Number.isSafeInteger(id) || id < 0) return false;
        if (entry.problem_name !== request.problem.id) return false;
        const apiLanguage = yosupoLanguageLabel(String(entry.lang ?? ''));
        if (
            !selectLanguageOption(request.language, [
                { value: String(entry.lang ?? ''), label: apiLanguage },
            ])
        ) {
            return false;
        }
        const submittedAt = Date.parse(String(entry.submission_time ?? ''));
        return (
            !Number.isFinite(attemptedAtMs) ||
            !Number.isFinite(submittedAt) ||
            Math.abs(submittedAt - attemptedAtMs) <= 5 * 60 * 1000
        );
    });
    for (const candidate of candidates) {
        const id = String(candidate.id);
        const detail = await fetchStatusPage(
            `${YOSUPO_API_ORIGIN}/submissions/${id}`,
            { cache: 'no-store' },
            { maxRetries: 2 },
        );
        if (!detail.ok) continue;
        const source = ((await detail.json()) as { source?: unknown }).source;
        if (
            typeof source === 'string' &&
            (await hashSource(source)) === request.sourceHash
        ) {
            return receipt(request.jobId, id);
        }
    }
    return null;
};

const yosupoLanguageLabel = (id: string): string => {
    if (id === 'cpp') return 'C++23';
    if (/^cpp\d+$/.test(id)) return `C++${id.slice(3)}`;
    if (id === 'pypy3') return 'PyPy 3';
    if (id === 'python3') return 'Python 3';
    if (id === 'rust') return 'Rust stable 2024';
    return id;
};

const hashSource = async (source: string): Promise<string> => {
    const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(source.replace(/\r\n?/g, '\n')),
    );
    return Array.from(new Uint8Array(digest))
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
};
