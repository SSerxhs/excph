import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import {
    findSubmitButton,
    fetchStatusPage,
    parseBytes,
    parseMilliseconds,
    selectOptions,
    setNativeValue,
    wait,
} from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

// A successful AtCoder form post normally redirects to /submissions/me, but
// the new row may lag behind that navigation for a few seconds. Keep looking
// without ever posting the form again.
const RECOVERY_ATTEMPTS = 20;

export class AtCoderAdapter implements OjAdapter {
    public readonly id = 'atcoder' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return url.hostname === 'atcoder.jp';
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        return `https://atcoder.jp/contests/${request.problem.contestId}/submit?taskScreenName=${encodeURIComponent(request.problem.id)}&lang=en`;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const select = findAtCoderLanguageSelect(
            context.document,
            currentAtCoderTask(context.document),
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
        const task = context.document.querySelector<HTMLSelectElement>(
            'select[name="data.TaskScreenName"], #select-task',
        );
        if (!task) {
            throw new Error(
                'adapter_outdated: 没有找到 AtCoder 题目选择框，提交页结构可能已经变化。',
            );
        }
        setNativeValue(task, request.problem.id);
        const languageSelect = findAtCoderLanguageSelect(
            context.document,
            request.problem.id,
        );
        const source = context.document.querySelector<HTMLTextAreaElement>(
            'textarea[name="sourceCode"], #sourceCode',
        );
        const form = (source?.closest('form') ??
            task.closest('form')) as HTMLFormElement | null;
        if (!languageSelect || !source || !form) {
            throw new Error(
                'adapter_outdated: 没有找到 AtCoder 语言或源码输入区域，提交页结构可能已经变化。',
            );
        }
        const options = selectOptions(languageSelect);
        this.languageCache = updateLanguageCache(this.languageCache, options);
        const language = this.selectLanguage(
            request.language,
            this.languageCache.options,
            request.languagePreferences,
        );
        if (!language) {
            throw new Error('language_unavailable: AtCoder 当前不支持此语言。');
        }
        setNativeValue(languageSelect, language.value);
        setNativeValue(source, request.sourceCode);
        const submit = findSubmitButton(form);
        if (!submit) {
            throw new Error(
                'adapter_outdated: 没有找到 AtCoder 提交按钮，提交页结构可能已经变化。',
            );
        }
        await context.assertCanCommit?.();
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
            const result = (await chrome.runtime.sendMessage({
                type: 'cph-atcoder-submit-main-world',
                jobId: request.jobId,
                language: language.value,
            })) as {
                ok: boolean;
                status: number;
                formSubmitted?: boolean;
                needsUserAction?: boolean;
                submissionId?: string;
                error?: string;
            };
            if (result.ok && result.formSubmitted) return null;
            if (result.needsUserAction) {
                throw new Error(
                    `needs_user_action: ${result.error ?? '请在当前浏览器标签页完成 Cloudflare 人机验证。'}`,
                );
            }
            if (!result.ok || !result.submissionId) {
                throw new Error(
                    `submit_failed: ${result.error ?? `AtCoder 提交失败（状态码 ${result.status}）。`}`,
                );
            }
            return {
                jobId: request.jobId,
                submissionId: result.submissionId,
                detailUrl: `https://atcoder.jp/contests/${request.problem.contestId}/submissions/${result.submissionId}`,
            };
        }
        if (form.requestSubmit && submit instanceof HTMLElement)
            form.requestSubmit(submit as HTMLButtonElement);
        else submit.click();
        return null;
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        return findAtCoderReceipt(request, context.location);
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        _context: SubmitContext,
        attemptedAt: string,
    ): Promise<SubmissionReceipt | null> {
        for (let attempt = 0; attempt < RECOVERY_ATTEMPTS; attempt += 1) {
            const receipt = await recoverAtCoderReceiptOnce(
                request,
                attemptedAt,
            );
            if (receipt) return receipt;
            if (attempt + 1 < RECOVERY_ATTEMPTS) await wait(1500);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        const contestId = new URL(receipt.detailUrl).pathname.match(
            /^\/contests\/([^/]+)\/submissions\/\d+\/?$/,
        )?.[1];
        const liveUrl = contestId
            ? `https://atcoder.jp/contests/${contestId}/submissions/me/status/json`
            : undefined;
        for (let attempt = 0; attempt < 180; attempt += 1) {
            let interval = 2000;
            if (liveUrl) {
                try {
                    const liveResponse = await fetchStatusPage(liveUrl, {
                        credentials: 'include',
                        cache: 'no-store',
                    });
                    if (liveResponse.ok) {
                        const payload = (await liveResponse.json()) as {
                            Result?: Record<
                                string,
                                {
                                    Html?: string;
                                    Interval?: number;
                                }
                            >;
                        };
                        const live = parseAtCoderStatusPayload(
                            payload,
                            receipt,
                        );
                        if (live.event) {
                            yield live.event;
                            if (live.event.state !== 'judging') return;
                        }
                        interval = live.interval ?? interval;
                        await wait(interval);
                        continue;
                    }
                } catch {
                    // A transient redirect/edge failure must not turn an
                    // already confirmed submission into "提交失败". Fall back
                    // to the exact detail page, then retry the next cycle.
                }
            }
            try {
                const response = await fetchStatusPage(receipt.detailUrl, {
                    credentials: 'include',
                    cache: 'no-store',
                });
                if (!response.ok)
                    throw new Error(`status_http_${response.status}`);
                const parsed = new DOMParser().parseFromString(
                    await response.text(),
                    'text/html',
                );
                const event = parseAtCoderStatusDocument(parsed, receipt);
                if (event) {
                    yield event;
                    if (event.state !== 'judging') return;
                }
            } catch {
                // Keep polling this exact submission ID. No form submission
                // is performed anywhere in the observation path.
            }
            await wait(interval);
        }
        throw new Error('verdict_timeout');
    }
}

const currentAtCoderTask = (document: Document): string | undefined =>
    document.querySelector<HTMLSelectElement>(
        'select[name="data.TaskScreenName"], #select-task',
    )?.value;

const findAtCoderLanguageSelect = (
    document: Document,
    taskId?: string,
): HTMLSelectElement | null => {
    const escaped = taskId
        ? taskId.replace(/[^A-Za-z0-9_-]/g, (value) => `\\${value}`)
        : undefined;
    return (
        (escaped
            ? document.querySelector<HTMLSelectElement>(
                  `#select-lang-${escaped} select[name="data.LanguageId"]`,
              )
            : null) ??
        document.querySelector<HTMLSelectElement>(
            'select[name="data.LanguageId"]',
        )
    );
};

export const findAtCoderReceipt = (
    request: SubmissionRequest,
    location: Location,
): SubmissionReceipt | null => {
    const direct = location.pathname.match(
        /^\/contests\/([^/]+)\/submissions\/(\d+)\/?$/,
    );
    if (!direct || direct[1] !== request.problem.contestId) return null;
    return {
        jobId: request.jobId,
        submissionId: direct[2],
        detailUrl: `https://atcoder.jp/contests/${direct[1]}/submissions/${direct[2]}`,
    };
};

export const parseAtCoderStatusDocument = (
    document: Document,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const row =
        document.querySelector<HTMLTableRowElement>(
            `tr[data-id="${receipt.submissionId}"]`,
        ) ??
        Array.from(document.querySelectorAll<HTMLTableRowElement>('tr')).find(
            (candidate) =>
                Array.from(candidate.querySelectorAll('a')).some((link) =>
                    link
                        .getAttribute('href')
                        ?.endsWith(`/submissions/${receipt.submissionId}`),
                ),
        );
    const root: ParentNode = row ?? document;
    const statusCandidates = Array.from(
        root.querySelectorAll<HTMLElement>(
            '#judge-status, [data-status], .label, [data-original-title]',
        ),
    ).flatMap((element) => [
        {
            element,
            value: element.dataset.status?.trim(),
        },
        {
            element,
            value: element.dataset.originalTitle?.trim(),
        },
        {
            element,
            value: element.textContent?.trim(),
        },
    ]);
    const progress = statusCandidates
        .map((candidate) =>
            candidate.value?.match(/(?:^|\s|\()(\d+)\s*\/\s*(\d+)(?:$|\s|\))/),
        )
        .find((match): match is RegExpMatchArray => Boolean(match));
    const status = statusCandidates
        .map((candidate) => ({
            element: candidate.element,
            verdict: candidate.value
                ? extractAtCoderVerdict(candidate.value)
                : undefined,
        }))
        .find((candidate) => candidate.verdict);
    const verdict =
        status?.verdict ?? (progress ? `${progress[1]}/${progress[2]}` : '');
    if (!verdict) return null;
    const statusCell = status?.element.closest('td');
    const cells = row
        ? Array.from(row.querySelectorAll<HTMLTableCellElement>('td'))
        : [];
    const statusIndex = statusCell ? cells.indexOf(statusCell) : -1;
    const resourceTexts = (
        statusIndex >= 0 ? cells.slice(statusIndex + 1) : []
    ).map((cell) => cell.textContent?.trim() ?? '');
    const timeText = resourceTexts.find((text) =>
        /\b\d+(?:\.\d+)?\s*(?:ms|s)\b/i.test(text),
    );
    const memoryText = resourceTexts.find((text) =>
        /\b\d+(?:\.\d+)?\s*(?:KB|KiB|MB|MiB|B)\b/i.test(text),
    );
    const namedTestNumber = verdict.match(/(?:test|case)\s*#?\s*(\d+)/i)?.[1];
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state: status ? normalizeVerdict(verdict) : 'judging',
        submissionId: receipt.submissionId,
        verdict,
        testNumber: progress
            ? Number(progress[1])
            : namedTestNumber
              ? Number(namedTestNumber)
              : undefined,
        testTotal: progress ? Number(progress[2]) : undefined,
        timeMs: timeText ? parseMilliseconds(timeText) : undefined,
        memoryBytes: memoryText ? parseBytes(memoryText) : undefined,
        detailUrl: receipt.detailUrl,
    };
};

const extractAtCoderVerdict = (value: string): string | undefined => {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (normalizeVerdict(trimmed) !== 'rejected') return trimmed;
    const code = trimmed.match(
        /(?:^|[\s([{:/])((?:AC|WJ|WR|WA|TLE|MLE|RE|CE|OLE|IE|PE|JE|UKE))(?=$|[\s)\]}:/])/i,
    )?.[1];
    if (code) return code.toUpperCase();
    return /^(?:WRONG ANSWER|TIME LIMIT EXCEEDED|MEMORY LIMIT EXCEEDED|RUNTIME ERROR|COMPILATION ERROR|OUTPUT LIMIT EXCEEDED|INTERNAL ERROR|JUDGE ERROR|PRESENTATION ERROR|UNKNOWN ERROR)$/i.test(
        trimmed,
    )
        ? trimmed
        : undefined;
};

export const parseAtCoderStatusPayload = (
    payload: {
        Result?: Record<string, { Html?: string; Interval?: number }>;
    },
    receipt: SubmissionReceipt,
): {
    event: Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null;
    interval?: number;
} => {
    const item = payload.Result?.[receipt.submissionId];
    if (!item?.Html) return { event: null };
    const document = new DOMParser().parseFromString(
        `<table><tbody><tr data-id="${receipt.submissionId}">${item.Html}</tr></tbody></table>`,
        'text/html',
    );
    const requestedInterval = Number(item.Interval);
    return {
        event: parseAtCoderStatusDocument(document, receipt),
        interval: Number.isFinite(requestedInterval)
            ? Math.min(5000, Math.max(500, requestedInterval))
            : undefined,
    };
};

const recoverAtCoderReceiptOnce = async (
    request: SubmissionRequest,
    attemptedAt: string,
): Promise<SubmissionReceipt | null> => {
    const url = `https://atcoder.jp/contests/${request.problem.contestId}/submissions/me?f.Task=${encodeURIComponent(request.problem.id)}&lang=en`;
    const response = await fetchStatusPage(url, {
        credentials: 'include',
        cache: 'no-store',
    });
    if (!response.ok) return null;
    const document = new DOMParser().parseFromString(
        await response.text(),
        'text/html',
    );
    const candidates = collectAtCoderCandidates(document, request, attemptedAt);
    for (const candidate of candidates.slice(0, 10)) {
        const detail = await fetchStatusPage(candidate.detailUrl, {
            credentials: 'include',
            cache: 'no-store',
        });
        if (!detail.ok) continue;
        const parsed = new DOMParser().parseFromString(
            await detail.text(),
            'text/html',
        );
        const source = parsed.querySelector('#submission-code')?.textContent;
        if (
            source !== undefined &&
            source !== null &&
            (await atCoderDisplayedSourceMatchesHash(
                source,
                request.sourceHash,
            ))
        ) {
            return candidate;
        }
    }
    return null;
};

export const collectAtCoderCandidates = (
    document: Document,
    request: SubmissionRequest,
    attemptedAt: string,
): SubmissionReceipt[] => {
    const attemptedAtMs = Date.parse(attemptedAt);
    return Array.from(document.querySelectorAll<HTMLTableRowElement>('tr'))
        .map((row) => {
            const link = Array.from(
                row.querySelectorAll<HTMLAnchorElement>('a'),
            ).find((anchor) =>
                /\/submissions\/\d+/.test(anchor.getAttribute('href') ?? ''),
            );
            const submissionId = link
                ?.getAttribute('href')
                ?.match(/\/submissions\/(\d+)/)?.[1];
            const taskHref = Array.from(
                row.querySelectorAll<HTMLAnchorElement>('a'),
            )
                .map((anchor) => anchor.getAttribute('href') ?? '')
                .find((href) => href.includes(`/tasks/${request.problem.id}`));
            const timeElement = row.querySelector('time');
            // AtCoder's real submissions table commonly uses
            // <time>2026-08-22 19:08:57+0900</time> without a datetime
            // attribute. Requiring datetime made every row disappear from
            // receipt recovery even though the submission was already there.
            const time =
                timeElement?.getAttribute('datetime') ??
                timeElement?.textContent?.trim();
            const submittedAt = time ? parseAtCoderTimestamp(time) : NaN;
            if (
                !submissionId ||
                !taskHref ||
                !Number.isFinite(submittedAt) ||
                (Number.isFinite(attemptedAtMs) &&
                    (submittedAt < attemptedAtMs - 10_000 ||
                        submittedAt > Date.now() + 60_000))
            ) {
                return null;
            }
            return {
                jobId: request.jobId,
                submissionId,
                detailUrl: `https://atcoder.jp/contests/${request.problem.contestId}/submissions/${submissionId}`,
            };
        })
        .filter((value): value is SubmissionReceipt => value !== null);
};

export const parseAtCoderTimestamp = (value: string): number => {
    const trimmed = value.trim();
    // Normalize AtCoder's server-rendered `YYYY-MM-DD HH:mm:ss+0900` into an
    // ISO form rather than depending on implementation-specific Date.parse.
    const normalized = trimmed.replace(
        /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})([+-]\d{2})(\d{2})$/,
        '$1T$2$3:$4',
    );
    return Date.parse(normalized);
};

/**
 * Browser-rendered source can contain one presentation newline that was not
 * part of the submitted file. Compare the exact normalized source first, then
 * remove exactly one newline; never trim arbitrary user whitespace.
 */
export const atCoderDisplayedSourceMatchesHash = async (
    displayedSource: string,
    expectedHash: string,
): Promise<boolean> => {
    const canonical = displayedSource.replace(/\r\n?/g, '\n');
    if ((await hashSource(canonical)) === expectedHash) return true;
    if (!canonical.endsWith('\n')) return false;
    return (await hashSource(canonical.slice(0, -1))) === expectedHash;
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
