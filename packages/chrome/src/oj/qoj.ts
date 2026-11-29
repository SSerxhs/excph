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

export class QojAdapter implements OjAdapter {
    public readonly id = 'qoj' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'qoj.ac' ||
            url.hostname.endsWith('.qoj.ac') ||
            url.hostname === 'uoj.ac' ||
            url.hostname.endsWith('.uoj.ac')
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        const origin = new URL(request.problem.url).origin;
        return request.problem.contestId
            ? `${origin}/contest/${request.problem.contestId}/problem/${request.problem.id}`
            : `${origin}/problem/${request.problem.id}`;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const form = qojAnswerForm(context.document);
        const selects = form
            ? Array.from(
                  form.querySelectorAll<HTMLSelectElement>(
                      'select[name$="_language"]',
                  ),
              )
            : [];
        const options = selects.length === 1 ? selectOptions(selects[0]) : [];
        this.languageCache = updateLanguageCache(this.languageCache, options);
        return this.languageCache.options;
    }

    public selectLanguage = selectLanguageOption;

    public async submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        const form = qojAnswerForm(context.document);
        if (!form) {
            throw new Error(
                'adapter_outdated: 没有找到 QOJ/UOJ 官方提交表单（阶段=表单）。',
            );
        }
        const editors = Array.from(
            form.querySelectorAll<HTMLTextAreaElement>(
                'textarea[name$="_editor"]',
            ),
        );
        const languages = Array.from(
            form.querySelectorAll<HTMLSelectElement>(
                'select[name$="_language"]',
            ),
        );
        if (editors.length !== 1 || languages.length !== 1) {
            throw new Error(
                'unsupported_problem_type: QOJ 多文件题和仅提交输出的题目需要在浏览器中处理。',
            );
        }
        const language = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!language) {
            throw new Error('language_unavailable: 当前题目不支持这种语言。');
        }
        form.querySelector<HTMLInputElement>(
            'input[name$="_upload_type"][value="editor"]',
        )?.click();
        setNativeValue(languages[0], language.value);
        setNativeValue(editors[0], request.sourceCode);
        const submit =
            form.querySelector<HTMLElement>('[name="submit-answer"]') ??
            findSubmitButton(form);
        if (!submit) {
            throw new Error(
                'adapter_outdated: 没有找到 QOJ/UOJ 提交按钮（阶段=表单）。',
            );
        }
        await context.assertCanCommit?.();
        submit.click();
        return null;
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        return (
            findQojReceipt(request, context.location) ??
            findQojReceiptInList(request, context.document, context.location)
        );
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
        attemptedAt: string,
    ): Promise<SubmissionReceipt | null> {
        const username = extractQojUsername(context.document);
        if (!username) {
            context.diagnostic?.('qoj_recovery_user', 'not_found');
            return null;
        }
        for (let attempt = 0; attempt < 10; attempt += 1) {
            try {
                const receipt = await recoverQojReceiptOnce(
                    request,
                    attemptedAt,
                    username,
                    context.diagnostic,
                );
                if (receipt) return receipt;
            } catch (error) {
                if (!String(error).includes('rate_limited')) throw error;
            }
            if (attempt + 1 < 10) await wait(3000);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previousSignature = '';
        // QOJ/UOJ already refreshes its status-details row every 500 ms and
        // reloads the page at the real terminal state. Reading that live DOM
        // is both faster and avoids duplicate status requests being rate
        // limited. A reload starts a fresh content script and resumes this job.
        for (let attempt = 0; attempt < 600; attempt += 1) {
            const event = parseQojStatusDocument(context.document, receipt);
            if (event) {
                const signature = JSON.stringify(event);
                if (signature !== previousSignature) {
                    previousSignature = signature;
                    yield event;
                }
                if (event.state !== 'judging') return;
            }
            await wait(500);
        }
        throw new Error('verdict_timeout');
    }
}

const qojAnswerForm = (document: Document): HTMLFormElement | null =>
    document.querySelector<HTMLFormElement>('#form-answer');

export const findQojReceipt = (
    request: SubmissionRequest,
    location: Location,
): SubmissionReceipt | null => {
    const id = location.pathname.match(/^\/submission\/(\d+)\/?$/)?.[1];
    return id
        ? {
              jobId: request.jobId,
              submissionId: id,
              detailUrl: `${location.origin}/submission/${id}`,
          }
        : null;
};

export const findQojReceiptInList = (
    request: SubmissionRequest,
    document: Document,
    location: Location,
): SubmissionReceipt | null => {
    if (
        !/^\/submissions\/?$/.test(location.pathname) &&
        !/^\/contest\/\d+\/submissions\/?$/.test(location.pathname)
    ) {
        return null;
    }
    const username = extractQojUsername(document);
    if (!username) return null;
    for (const row of Array.from(
        document.querySelectorAll<HTMLTableRowElement>('tr'),
    )) {
        const links = Array.from(row.querySelectorAll<HTMLAnchorElement>('a'));
        const submissionHref = links
            .map((link) => link.getAttribute('href') ?? '')
            .find((href) => /^\/submission\/\d+\/?$/.test(href));
        const submissionId = submissionHref?.match(/\d+/)?.[0];
        if (!submissionId) continue;
        const matchesProblem = links.some((link) =>
            new RegExp(`/problem/${request.problem.id}(?:$|[/?#])`).test(
                link.getAttribute('href') ?? '',
            ),
        );
        const matchesUser = links.some((link) => {
            const href = link.getAttribute('href') ?? '';
            const linkedUser = href.match(
                /\/(?:user\/)?profile\/([^/?#]+)(?:[/?#]|$)/,
            )?.[1];
            return linkedUser
                ? decodeURIComponent(linkedUser) === username
                : false;
        });
        const rowText = row.textContent?.trim() ?? '';
        const matchesLanguage = Boolean(
            selectLanguageOption(request.language, [
                { value: 'row', label: rowText },
            ]),
        );
        if (matchesProblem && matchesUser && matchesLanguage) {
            return {
                jobId: request.jobId,
                submissionId,
                detailUrl: `${location.origin}/submission/${submissionId}`,
            };
        }
    }
    return null;
};

export const parseQojStatusDocument = (
    document: Document,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const exactRow = Array.from(
        document.querySelectorAll<HTMLTableRowElement>('tr'),
    ).find((row) =>
        Array.from(row.querySelectorAll<HTMLAnchorElement>('a')).some(
            (link) =>
                link.getAttribute('href') ===
                `/submission/${receipt.submissionId}`,
        ),
    );
    const statusDetailsRow = document.querySelector<HTMLElement>(
        `#status_details_${receipt.submissionId}`,
    );
    const statusNode =
        statusDetailsRow?.querySelector<HTMLElement>(
            '.uoj-status-details-text-div, .uoj-status-details-text, [data-status], .submission-status',
        ) ??
        exactRow?.querySelector<HTMLElement>(
            '.uoj-status-details-text-div, .uoj-status-details-text, [data-status], .submission-status',
        ) ??
        document.querySelector<HTMLElement>(
            '.uoj-status-details-text-div, .uoj-status-details-text, [data-status], .submission-status',
        );
    const scoreNode = exactRow?.querySelector<HTMLElement>('.uoj-score');
    const errorNode = exactRow?.querySelector<HTMLElement>('a.small');
    const score = scoreNode?.textContent?.trim();
    const liveStatus =
        statusNode?.getAttribute('data-status') ??
        statusNode?.textContent?.trim() ??
        '';
    // A score can be present while QOJ is still judging (it is the current
    // accumulated score). The live status row is authoritative until QOJ says
    // Judged and reloads the page with the final result row.
    const stillJudging =
        Boolean(liveStatus) &&
        !/\bjudged\b|\bfinished\b|\bdone\b/i.test(liveStatus);
    const status = stillJudging
        ? liveStatus
        : (score ?? errorNode?.textContent?.trim() ?? liveStatus);
    if (!status) return null;
    const text = `${statusNode?.textContent ?? ''} ${exactRow?.textContent ?? ''}`;
    const testNumber = text.match(/(?:test|case|subtask)\s*#?\s*(\d+)/i)?.[1];
    const state = stillJudging
        ? 'judging'
        : /^(?:AC|ACCEPTED)(?:\s*[✓✔])?$/i.test(status)
          ? 'accepted'
          : normalizeVerdict(status);
    const numericScore = score?.match(/^([\d.]+)/)?.[1];
    const details = parseQojDetailedResources(document);
    const columns = exactRow ? parseQojResourceColumns(exactRow) : {};
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict: status,
        score:
            state !== 'judging' && numericScore !== undefined
                ? Number(numericScore)
                : undefined,
        testNumber: testNumber ? Number(testNumber) : undefined,
        timeMs:
            state === 'judging'
                ? undefined
                : (details.timeMs ?? columns.timeMs),
        memoryBytes:
            state === 'judging'
                ? undefined
                : (details.memoryBytes ?? columns.memoryBytes),
        detailUrl: receipt.detailUrl,
    };
};

export const parseQojDetailedResources = (
    document: Document,
): { timeMs?: number; memoryBytes?: number } => {
    const times: number[] = [];
    const memories: number[] = [];
    for (const row of Array.from(
        document.querySelectorAll<HTMLElement>(
            '[id$="_details_accordion"] .card-header .row',
        ),
    )) {
        const value = row.textContent ?? '';
        const time = value.match(/\btime\s*:\s*([\d.]+)\s*ms\b/i);
        const memory = value.match(
            /\bmemory\s*:\s*([\d.]+)\s*(kb|kib|mb|mib|b)\b/i,
        );
        if (time) times.push(Number(time[1]));
        if (memory) {
            const parsed = parseBytes(`${memory[1]} ${memory[2]}`);
            if (parsed !== undefined) memories.push(parsed);
        }
    }
    return {
        timeMs: times.length ? Math.max(...times) : undefined,
        memoryBytes: memories.length ? Math.max(...memories) : undefined,
    };
};

export const parseQojResourceColumns = (
    row: HTMLTableRowElement,
): { timeMs?: number; memoryBytes?: number } => {
    const table = row.closest('table');
    if (!table) return {};
    const headerRows = Array.from(
        table.querySelectorAll<HTMLTableRowElement>('thead tr'),
    );
    const headerRow = headerRows[headerRows.length - 1];
    if (!headerRow) return {};
    const headers = Array.from(headerRow.children).map((cell) =>
        [
            cell.textContent ?? '',
            cell.getAttribute('title') ?? '',
            cell.getAttribute('aria-label') ?? '',
            cell.getAttribute('data-original-title') ?? '',
        ]
            .join(' ')
            .trim()
            .toLowerCase(),
    );
    const cells = Array.from(row.children);
    const timeIndex = headers.findIndex(
        (header) =>
            /used\s*time|running\s*time|execution\s*time|运行时间|用时|実行時間/.test(
                header,
            ) && !/submit|judge|提交|评测|判定/.test(header),
    );
    const memoryIndex = headers.findIndex((header) =>
        /used\s*memory|memory\s*used|peak\s*memory|内存|記憶域|メモリ/.test(
            header,
        ),
    );
    return {
        timeMs:
            timeIndex >= 0 && cells[timeIndex]
                ? parseMilliseconds(cells[timeIndex].textContent ?? '')
                : undefined,
        memoryBytes:
            memoryIndex >= 0 && cells[memoryIndex]
                ? parseBytes(cells[memoryIndex].textContent ?? '')
                : undefined,
    };
};

export const extractQojUsername = (document: Document): string | null => {
    for (const link of Array.from(
        document.querySelectorAll<HTMLAnchorElement>(
            'a[href*="/user/profile/"], a[href^="/profile/"]',
        ),
    )) {
        const href = link.getAttribute('href') ?? '';
        const username = href.match(
            /\/(?:user\/)?profile\/([^/?#]+)(?:[/?#]|$)/,
        )?.[1];
        if (username) return decodeURIComponent(username);
    }
    return null;
};

export const qojSourceBlocks = (document: Document): string[] =>
    Array.from(
        document.querySelectorAll<HTMLElement>(
            '.card-body pre code, pre code[class^="sh_"], pre[name="source"]',
        ),
    )
        .map((node) => node.textContent ?? '')
        .filter((source) => source.length > 0);

export const recoverQojReceiptOnce = async (
    request: SubmissionRequest,
    attemptedAt: string,
    username: string,
    diagnostic?: (stage: string, detail?: string) => void,
): Promise<SubmissionReceipt | null> => {
    const origin = new URL(request.problem.url).origin;
    const attemptedAtMs = Date.parse(attemptedAt);
    const query = `problem_id=${encodeURIComponent(request.problem.id)}&submitter=${encodeURIComponent(username)}`;
    const listUrls = [
        ...(request.problem.contestId
            ? [
                  `${origin}/contest/${encodeURIComponent(request.problem.contestId)}/submissions?${query}`,
              ]
            : []),
        `${origin}/submissions?${query}`,
    ];
    const candidates: SubmissionReceipt[] = [];
    for (const listUrl of listUrls) {
        const response = await fetchStatusPage(
            listUrl,
            { credentials: 'include', cache: 'no-store' },
            { maxRetries: 1 },
        );
        diagnostic?.(
            'qoj_recovery_list',
            `path=${new URL(listUrl).pathname};status=${response.status};ok=${response.ok}`,
        );
        if (!response.ok) continue;
        const document = new DOMParser().parseFromString(
            await response.text(),
            'text/html',
        );
        for (const row of Array.from(
            document.querySelectorAll<HTMLTableRowElement>('tr'),
        )) {
            const href = Array.from(
                row.querySelectorAll<HTMLAnchorElement>('a'),
            )
                .map((link) => link.getAttribute('href') ?? '')
                .find((value) => /^\/submission\/\d+\/?$/.test(value));
            const id = href?.match(/(\d+)\/?$/)?.[1];
            const time = row.querySelector('time')?.getAttribute('datetime');
            const submittedAt = time ? Date.parse(time) : NaN;
            if (
                id &&
                (!Number.isFinite(submittedAt) ||
                    !Number.isFinite(attemptedAtMs) ||
                    Math.abs(submittedAt - attemptedAtMs) <= 5 * 60 * 1000) &&
                !candidates.some((candidate) => candidate.submissionId === id)
            ) {
                candidates.push({
                    jobId: request.jobId,
                    submissionId: id,
                    detailUrl: `${origin}/submission/${id}`,
                });
            }
        }
    }
    diagnostic?.(
        'qoj_recovery_candidates',
        candidates.map((candidate) => candidate.submissionId).join(',') ||
            'none',
    );
    for (const candidate of candidates.slice(0, 10)) {
        const detail = await fetchStatusPage(
            candidate.detailUrl,
            {
                credentials: 'include',
                cache: 'no-store',
            },
            { maxRetries: 1 },
        );
        if (!detail.ok) continue;
        const parsed = new DOMParser().parseFromString(
            await detail.text(),
            'text/html',
        );
        const sourceMatches = await Promise.all(
            qojSourceBlocks(parsed).map((source) =>
                qojDisplayedSourceMatchesHash(source, request.sourceHash),
            ),
        );
        diagnostic?.(
            'qoj_recovery_candidate',
            `submissionId=${candidate.submissionId};status=${detail.status};sourceBlocks=${sourceMatches.length};matched=${sourceMatches.includes(true)}`,
        );
        if (sourceMatches.includes(true)) {
            // Lists are newest-first. Stop after the first exact source match
            // so a subsequent page reload cannot interrupt receipt recovery
            // while older, irrelevant submissions are still being checked.
            diagnostic?.('qoj_recovery_verified', candidate.submissionId);
            return candidate;
        }
    }
    diagnostic?.('qoj_recovery_verified', 'none');
    return null;
};

/**
 * UOJ/QOJ appends one presentation newline after every displayed source file.
 * Hash both the DOM text and the text with exactly that synthetic newline
 * removed. Removing all trailing whitespace would make different submissions
 * compare equal, so deliberately strip no more than one newline.
 */
export const qojDisplayedSourceMatchesHash = async (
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
