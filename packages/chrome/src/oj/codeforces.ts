import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageId,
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

const RECOVERY_WINDOW_MS = 5 * 60 * 1000;
const MAX_RECOVERY_CANDIDATES = 10;
const DEFAULT_RECOVERY_ATTEMPTS = 8;
const DEFAULT_RECOVERY_INTERVAL_MS = 1500;
const TERMINAL_DETAIL_ATTEMPTS = 4;
// Codeforces timestamps have second precision. A narrow window tolerates
// clock rounding without claiming an earlier serial test submission.
const DIRECT_STATUS_RECOVERY_WINDOW_MS = 5 * 1000;
const DIRECT_API_RECOVERY_WINDOW_MS = 5 * 1000;
const API_OBSERVE_FALLBACK_INTERVAL = 5;

type CodeforcesEvent = Omit<SubmissionEvent, 'sequence' | 'timestamp'>;

export type CodeforcesSubmissionCandidate = {
    submissionId: string;
    contestId: string;
    index: string;
    languageLabel: string;
    submittedAt?: number;
    detailUrl: string;
};

export class CodeforcesAdapter implements OjAdapter {
    public readonly id = 'codeforces' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'codeforces.com' ||
            url.hostname.endsWith('.codeforces.com')
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        const source = new URL(request.problem.url);
        if (/^\/gym\//.test(source.pathname)) {
            return `https://codeforces.com/gym/${request.problem.contestId}/submit`;
        }
        if (/^\/contest\//.test(source.pathname)) {
            return `https://codeforces.com/contest/${request.problem.contestId}/submit`;
        }
        return 'https://codeforces.com/problemset/submit';
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const select = context.document.querySelector<HTMLSelectElement>(
            'select[name="programTypeId"]',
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
        const select = context.document.querySelector<HTMLSelectElement>(
            'select[name="programTypeId"]',
        );
        const source = context.document.querySelector<HTMLTextAreaElement>(
            'textarea[name="source"], #sourceCodeTextarea',
        );
        const contestIndex = context.document.querySelector<
            HTMLSelectElement | HTMLInputElement
        >('[name="submittedProblemIndex"]');
        const problemCode = context.document.querySelector<HTMLInputElement>(
            '[name="submittedProblemCode"]',
        );
        const form = select?.closest('form') ?? source?.closest('form');
        if (!select || !source || !form) {
            throw new Error(
                'adapter_outdated: 没有找到 Codeforces 官方提交表单（阶段=表单，控件=programTypeId/source）。',
            );
        }
        const language = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!language)
            throw new Error(
                'language_unavailable: Codeforces 当前不支持这种语言。',
            );
        setNativeValue(select, language.value);
        setNativeValue(source, request.sourceCode);
        if (contestIndex && request.problem.index)
            setNativeValue(contestIndex, request.problem.index);
        if (problemCode && request.problem.contestId && request.problem.index) {
            setNativeValue(
                problemCode,
                `${request.problem.contestId}${request.problem.index}`,
            );
        }
        const submitButton = findSubmitButton(form);
        if (!submitButton) {
            throw new Error(
                'adapter_outdated: 没有找到 Codeforces 提交按钮（阶段=表单，控件=submit）。',
            );
        }
        context.diagnostic?.(
            'codeforces_form_ready',
            [
                `page=${context.location.origin}${context.location.pathname}`,
                `action=${safeCodeforcesPath(form.getAttribute('action') ?? context.location.href)}`,
                `method=${(form.method || 'get').toUpperCase()}`,
                `fields=${Array.from(form.elements)
                    .map((element) => element.getAttribute('name'))
                    .filter(Boolean)
                    .join(',')}`,
                `language=${language.label}[${language.value}]`,
                `problem=${request.problem.contestId ?? ''}${request.problem.index ?? ''}`,
                `sourceLength=${request.sourceCode.length}`,
                `sourceHashPrefix=${request.sourceHash.slice(0, 12)}`,
                `submitter=${submitButton.tagName.toLowerCase()}[type=${submitButton.getAttribute('type') ?? 'unknown'}]`,
            ].join(';'),
        );
        context.diagnostic?.(
            'codeforces_form_dispatching',
            `mode=native_submit;page=${context.location.origin}${context.location.pathname}`,
        );
        await context.assertCanCommit?.();
        const dispatchMode = submitCodeforcesForm(form, submitButton);
        context.diagnostic?.(
            'codeforces_form_dispatched',
            `mode=${dispatchMode};page=${context.location.origin}${context.location.pathname}`,
        );
        return null;
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        return findCodeforcesReceipt(
            request,
            context.document,
            context.location,
        );
    }

    public recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
        attemptedAt: string,
    ): Promise<SubmissionReceipt | null> {
        return recoverCodeforcesReceipt(
            request,
            context.document,
            attemptedAt,
            {
                currentUrl: context.location.href,
                diagnostic: context.diagnostic,
            },
        );
    }

    public async *observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let realtime: WebSocket | undefined;
        const realtimeEvents: CodeforcesEvent[] = [];
        let pendingTerminal: CodeforcesEvent | undefined;
        let terminalDetailAttempts = 0;
        const gc =
            context.document.querySelector<HTMLMetaElement>(
                'meta[name="gc"]',
            )?.content;
        if (gc) {
            try {
                realtime = new WebSocket(
                    `wss://pubsub.codeforces.com/ws/s_${gc}?_=${Date.now()}&tag=&time=&eventid=`,
                );
                realtime.onmessage = (message) => {
                    const parsed = parseCodeforcesRealtimeEvent(
                        String(message.data),
                        receipt,
                    );
                    if (parsed) realtimeEvents.push(parsed);
                };
                realtime.onerror = () => realtime?.close();
            } catch {
                realtime = undefined;
            }
        }
        try {
            for (let attempt = 0; attempt < 180; attempt += 1) {
                if (realtimeEvents.length > 0) {
                    const event = realtimeEvents.shift()!;
                    if (event.state === 'judging') {
                        yield event;
                    } else {
                        // Codeforces pubsub can announce the terminal verdict
                        // before (or without) its resource fields. Keep the AC
                        // locally, then enrich it from this exact submission's
                        // page instead of ending tracking immediately.
                        pendingTerminal = event;
                    }
                }
                let event: CodeforcesEvent | null;
                try {
                    event = await fetchCodeforcesObservedEvent(receipt);
                } catch (error) {
                    const apiEvent = await fetchCodeforcesApiEvent(
                        receipt,
                        context.document,
                    );
                    if (!pendingTerminal) {
                        if (!apiEvent) throw error;
                        event = apiEvent;
                    } else {
                        event = apiEvent;
                    }
                }
                if (
                    (!event || event.state === 'judging') &&
                    attempt % API_OBSERVE_FALLBACK_INTERVAL === 0
                ) {
                    event = preferCodeforcesObservedEvent(
                        event,
                        await fetchCodeforcesApiEvent(
                            receipt,
                            context.document,
                        ),
                    );
                }
                if (pendingTerminal) {
                    terminalDetailAttempts += 1;
                    let enriched = mergeCodeforcesTerminalEvent(
                        pendingTerminal,
                        event,
                    );
                    if (
                        !hasCodeforcesResourceUsage(enriched) &&
                        terminalDetailAttempts === 1
                    ) {
                        const apiEvent = await fetchCodeforcesApiEvent(
                            receipt,
                            context.document,
                        );
                        enriched = mergeCodeforcesTerminalEvent(
                            enriched,
                            apiEvent,
                        );
                    }
                    if (
                        hasCodeforcesResourceUsage(enriched) ||
                        terminalDetailAttempts >= TERMINAL_DETAIL_ATTEMPTS
                    ) {
                        yield enriched;
                        return;
                    }
                    await wait(1000);
                    continue;
                }
                if (!event) {
                    await wait(2000);
                    continue;
                }
                yield event;
                if (event.state !== 'judging') return;
                await wait(2000);
            }
            throw new Error('verdict_timeout');
        } finally {
            realtime?.close();
        }
    }
}

export const submitCodeforcesForm = (
    form: HTMLFormElement,
    fallbackButton: HTMLElement,
): 'nativeSubmit' | 'click' => {
    const submitterName = fallbackButton.getAttribute('name');
    if (submitterName) {
        const mirror = form.ownerDocument.createElement('input');
        mirror.type = 'hidden';
        mirror.name = submitterName;
        mirror.value = fallbackButton.getAttribute('value') ?? '';
        form.appendChild(mirror);
    }
    const formConstructor = form.ownerDocument.defaultView?.HTMLFormElement;
    const nativeSubmit = formConstructor
        ? Object.getOwnPropertyDescriptor(formConstructor.prototype, 'submit')
              ?.value
        : undefined;
    if (typeof nativeSubmit === 'function') {
        nativeSubmit.call(form);
        return 'nativeSubmit';
    }
    if (typeof form.submit === 'function') {
        form.submit();
        return 'nativeSubmit';
    }
    fallbackButton.click();
    return 'click';
};

export const parseCodeforcesRealtimeEvent = (
    raw: string,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    try {
        const envelope = JSON.parse(raw) as { text?: string };
        const payload = JSON.parse(envelope.text ?? raw) as {
            t?: string;
            d?: unknown[];
        };
        if (payload.t !== 's' || !Array.isArray(payload.d)) return null;
        const data = payload.d;
        if (String(data[1]) !== receipt.submissionId) return null;
        const verdict = typeof data[6] === 'string' ? data[6] : 'TESTING';
        const state = normalizeVerdict(verdict);
        return {
            protocolVersion: 1,
            jobId: receipt.jobId,
            state,
            submissionId: receipt.submissionId,
            verdict,
            testNumber:
                state === 'judging' && numericField(data[7]) !== undefined
                    ? numericField(data[7])! + 1
                    : numericField(data[8]),
            timeMs: numericField(data[9]),
            memoryBytes: numericField(data[10]),
            detailUrl: receipt.detailUrl,
        };
    } catch {
        return null;
    }
};

const numericField = (value: unknown): number | undefined => {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
};

export const hasCodeforcesResourceUsage = (event: CodeforcesEvent): boolean =>
    event.timeMs !== undefined && event.memoryBytes !== undefined;

/** Preserve the realtime terminal verdict while taking resource usage only
 * from the exact submission detail row when it is available. */
export const mergeCodeforcesTerminalEvent = (
    terminal: CodeforcesEvent,
    detail: CodeforcesEvent | null,
): CodeforcesEvent => ({
    ...terminal,
    testNumber: detail?.testNumber ?? terminal.testNumber,
    timeMs: detail?.timeMs ?? terminal.timeMs,
    memoryBytes: detail?.memoryBytes ?? terminal.memoryBytes,
    detailUrl: detail?.detailUrl ?? terminal.detailUrl,
});

export const parseCodeforcesStatusDocument = (
    document: Document,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const exact = Array.from(
        document.querySelectorAll<HTMLTableRowElement>('tr'),
    ).find((row) => rowSubmissionId(row) === receipt.submissionId);
    const isSubmissionDetail = Boolean(
        document.getElementById(
            `SubmissionDetailsFrameRoundBox-${receipt.submissionId}`,
        ) ?? document.querySelector('#program-source-text'),
    );
    const row =
        exact ??
        (isSubmissionDetail
            ? Array.from(
                  document.querySelectorAll<HTMLTableRowElement>('table tr'),
              ).find(
                  (candidate) => candidate.querySelectorAll('td').length >= 7,
              )
            : undefined);
    if (!row) return null;
    const cells = Array.from(row.querySelectorAll<HTMLTableCellElement>('td'));
    const verdictCell =
        row
            .querySelector<HTMLElement>('[class*="verdict"], [data-verdict]')
            ?.closest('td') ?? cells[cells.length >= 8 ? 5 : 4];
    const verdict =
        verdictCell?.getAttribute('data-verdict') ??
        verdictCell?.textContent?.trim() ??
        '';
    const state = normalizeVerdict(verdict);
    const testMatch = verdict.match(/(?:test|case)\s*#?\s*(\d+)/i);
    const timeCell =
        row.querySelector<HTMLElement>(
            '.time-consumed-cell, [data-time-consumed]',
        ) ?? cells[cells.length >= 8 ? 6 : 5];
    const memoryCell =
        row.querySelector<HTMLElement>(
            '.memory-consumed-cell, [data-memory-consumed]',
        ) ?? cells[cells.length >= 8 ? 7 : 6];
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict,
        testNumber: testMatch ? Number(testMatch[1]) : undefined,
        timeMs: parseMilliseconds(timeCell?.textContent ?? ''),
        memoryBytes: parseBytes(memoryCell?.textContent ?? ''),
        detailUrl: receipt.detailUrl,
    };
};

export const codeforcesStatusUrlFromReceipt = (
    receipt: SubmissionReceipt,
): string => {
    const url = new URL(receipt.detailUrl);
    url.pathname = url.pathname.replace(/\/submission\/\d+\/?$/, '/status');
    url.search = '';
    url.hash = '';
    return url.href;
};

export const freshCodeforcesStatusUrl = (
    value: string,
    now = Date.now(),
): string => {
    const url = new URL(value);
    url.searchParams.set('_cph', String(now));
    return url.href;
};

export const preferCodeforcesObservedEvent = (
    pageEvent: CodeforcesEvent | null,
    apiEvent: CodeforcesEvent | null,
): CodeforcesEvent | null => {
    if (!pageEvent) return apiEvent;
    if (!apiEvent) return pageEvent;
    if (pageEvent.state === 'judging' && apiEvent.state !== 'judging') {
        return apiEvent;
    }
    if (
        pageEvent.state === 'judging' &&
        apiEvent.state === 'judging' &&
        (apiEvent.testNumber ?? -1) > (pageEvent.testNumber ?? -1)
    ) {
        return apiEvent;
    }
    return pageEvent;
};

const fetchCodeforcesObservedEvent = async (
    receipt: SubmissionReceipt,
): Promise<CodeforcesEvent | null> => {
    const urls = [codeforcesStatusUrlFromReceipt(receipt), receipt.detailUrl];
    let lastError: Error | undefined;
    let hadSuccessfulResponse = false;
    let partialEvent: CodeforcesEvent | null = null;
    for (const originalUrl of [...new Set(urls)]) {
        const url = freshCodeforcesStatusUrl(originalUrl);
        const response = await fetchStatusPage(url, {
            credentials: 'include',
            cache: 'no-store',
            headers: {
                'Cache-Control': 'no-cache',
                Pragma: 'no-cache',
            },
        });
        if (!response.ok) {
            lastError = new Error(`status_http_${response.status}`);
            continue;
        }
        hadSuccessfulResponse = true;
        const parsed = new DOMParser().parseFromString(
            await response.text(),
            'text/html',
        );
        const event = parseCodeforcesStatusDocument(parsed, receipt);
        if (event && hasCodeforcesResourceUsage(event)) return event;
        if (event) partialEvent = event;
    }
    if (!hadSuccessfulResponse && lastError) throw lastError;
    return partialEvent;
};

export const codeforcesApiEventFromPayload = (
    payload: unknown,
    receipt: SubmissionReceipt,
): CodeforcesEvent | null => {
    const result = (payload as { status?: unknown; result?: unknown })?.result;
    if (
        (payload as { status?: unknown })?.status !== 'OK' ||
        !Array.isArray(result)
    ) {
        return null;
    }
    const raw = result.find(
        (candidate) =>
            String((candidate as Record<string, unknown>)?.id ?? '') ===
            receipt.submissionId,
    ) as Record<string, unknown> | undefined;
    if (!raw) return null;
    const verdict = typeof raw.verdict === 'string' ? raw.verdict : 'TESTING';
    const state = normalizeVerdict(verdict);
    const passedTestCount = numericField(raw.passedTestCount);
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict,
        testNumber:
            passedTestCount === undefined
                ? undefined
                : state === 'accepted'
                  ? passedTestCount
                  : passedTestCount + 1,
        timeMs: numericField(raw.timeConsumedMillis),
        memoryBytes: numericField(raw.memoryConsumedBytes),
        detailUrl: receipt.detailUrl,
    };
};

const codeforcesCurrentHandle = (document: Document): string | undefined => {
    const link = document.querySelector<HTMLAnchorElement>(
        '.lang-chooser a[href*="/profile/"], #header a[href*="/profile/"], a[href^="/profile/"], a[href*="codeforces.com/profile/"]',
    );
    const path = link ? linkPath(link) : '';
    return path.match(/^\/profile\/([^/?#]+)/)?.[1];
};

const fetchCodeforcesApiEvent = async (
    receipt: SubmissionReceipt,
    document: Document,
): Promise<CodeforcesEvent | null> => {
    const handle = codeforcesCurrentHandle(document);
    if (!handle) return null;
    try {
        const response = await fetchStatusPage(
            freshCodeforcesStatusUrl(
                `https://codeforces.com/api/user.status?handle=${encodeURIComponent(handle)}&from=1&count=20`,
            ),
            {
                credentials: 'include',
                cache: 'no-store',
                headers: {
                    'Cache-Control': 'no-cache',
                    Pragma: 'no-cache',
                },
            },
            { maxRetries: 2 },
        );
        if (!response.ok) return null;
        return codeforcesApiEventFromPayload(await response.json(), receipt);
    } catch {
        return null;
    }
};

export const findCodeforcesReceipt = (
    request: SubmissionRequest,
    _document: Document,
    location: Location,
): SubmissionReceipt | null => {
    const direct = location.pathname.match(
        /^\/(contest|gym)\/(\d+)\/submission\/(\d+)\/?$/,
    );
    if (!direct || direct[2] !== request.problem.contestId) return null;
    return {
        jobId: request.jobId,
        submissionId: direct[3],
        detailUrl: `https://codeforces.com/${direct[1]}/${direct[2]}/submission/${direct[3]}`,
    };
};

export const recoverCodeforcesReceipt = async (
    request: SubmissionRequest,
    currentDocument: Document,
    attemptedAt: string,
    options: {
        attempts?: number;
        intervalMs?: number;
        currentUrl?: string;
        diagnostic?: (stage: string, detail?: string) => void;
    } = {},
): Promise<SubmissionReceipt | null> => {
    const attempts = Math.max(1, options.attempts ?? DEFAULT_RECOVERY_ATTEMPTS);
    const intervalMs = Math.max(
        0,
        options.intervalMs ?? DEFAULT_RECOVERY_INTERVAL_MS,
    );
    for (let attempt = 0; attempt < attempts; attempt += 1) {
        options.diagnostic?.(
            'codeforces_recovery_attempt',
            `attempt=${attempt + 1}/${attempts};page=${safeCodeforcesPath(options.currentUrl)}`,
        );
        const receipt = await recoverCodeforcesReceiptOnce(
            request,
            currentDocument,
            attemptedAt,
            options,
        );
        if (receipt) {
            options.diagnostic?.(
                'codeforces_recovery_success',
                `attempt=${attempt + 1};submissionId=${receipt.submissionId};detail=${safeCodeforcesPath(receipt.detailUrl)}`,
            );
            return receipt;
        }
        if (attempt + 1 < attempts) await wait(intervalMs);
    }
    options.diagnostic?.(
        'codeforces_recovery_exhausted',
        `attempts=${attempts};intervalMs=${intervalMs}`,
    );
    return null;
};

const recoverCodeforcesReceiptOnce = async (
    request: SubmissionRequest,
    currentDocument: Document,
    attemptedAt: string,
    options: {
        currentUrl?: string;
        diagnostic?: (stage: string, detail?: string) => void;
    },
): Promise<SubmissionReceipt | null> => {
    const diagnostic = options.diagnostic;
    const attemptedAtMs = Date.parse(attemptedAt);
    const documents = [currentDocument];
    const unique = new Map<string, CodeforcesSubmissionCandidate>();
    const currentCandidates = collectCodeforcesCandidates(
        currentDocument,
    ).filter((candidate) =>
        candidateMatchesRequest(candidate, request, attemptedAtMs),
    );
    diagnostic?.(
        'codeforces_current_page_candidates',
        `page=${safeCodeforcesPath(options.currentUrl)};rows=${currentDocument.querySelectorAll('tr').length};matching=${candidateSummary(currentCandidates, attemptedAtMs)}`,
    );
    let apiCandidates: CodeforcesSubmissionCandidate[] = [];
    try {
        const apiUrl = codeforcesRecoveryApiUrl(request, currentDocument);
        diagnostic?.(
            'codeforces_api_query',
            `mode=${apiUrl.includes('/api/user.status') ? 'user.status' : 'contest.status'};account=${codeforcesProfileHandle(currentDocument) ?? 'not_found'}`,
        );
        const apiResponse = await fetchStatusPage(apiUrl, {
            credentials: 'include',
            cache: 'no-store',
        });
        diagnostic?.(
            'codeforces_api_response',
            `status=${apiResponse.status};ok=${apiResponse.ok};contentType=${apiResponse.headers.get('content-type') ?? 'unknown'}`,
        );
        if (apiResponse.ok) {
            apiCandidates = codeforcesCandidatesFromApi(
                await apiResponse.json(),
                request,
            );
            for (const candidate of apiCandidates) {
                if (candidateMatchesRequest(candidate, request, attemptedAtMs))
                    unique.set(candidate.submissionId, candidate);
            }
            diagnostic?.(
                'codeforces_api_candidates',
                `total=${apiCandidates.length};matching=${candidateSummary([...unique.values()], attemptedAtMs)}`,
            );
        }
    } catch (error) {
        diagnostic?.(
            'codeforces_api_error',
            error instanceof Error ? error.message : String(error),
        );
        // The authenticated HTML status page remains the fallback.
    }
    for (const candidate of currentCandidates) {
        unique.set(candidate.submissionId, candidate);
    }

    if (isCodeforcesOwnStatusPage(request, options.currentUrl)) {
        const directCandidates = [...unique.values()].filter(
            (candidate) =>
                candidate.submittedAt !== undefined &&
                Number.isFinite(attemptedAtMs) &&
                Math.abs(candidate.submittedAt - attemptedAtMs) <=
                    DIRECT_STATUS_RECOVERY_WINDOW_MS,
        );
        diagnostic?.(
            'codeforces_status_landing',
            `directCandidates=${candidateSummary(directCandidates, attemptedAtMs)}`,
        );
        if (directCandidates.length === 1) {
            return receiptFromCodeforcesCandidate(request, directCandidates[0]);
        }
    }
    const directApiCandidates = apiCandidates.filter(
        (candidate) =>
            candidateMatchesRequest(candidate, request, attemptedAtMs) &&
            candidate.submittedAt !== undefined &&
            Number.isFinite(attemptedAtMs) &&
            Math.abs(candidate.submittedAt - attemptedAtMs) <=
                DIRECT_API_RECOVERY_WINDOW_MS,
    );
    diagnostic?.(
        'codeforces_api_direct_recovery',
        `candidates=${candidateSummary(directApiCandidates, attemptedAtMs)}`,
    );
    if (directApiCandidates.length === 1) {
        return receiptFromCodeforcesCandidate(request, directApiCandidates[0]);
    }

    if (unique.size === 0) {
        const statusUrl = codeforcesStatusUrl(request);
        const response = await fetchStatusPage(statusUrl, {
            credentials: 'include',
            cache: 'no-store',
        });
        diagnostic?.(
            'codeforces_html_status_response',
            `page=${safeCodeforcesPath(statusUrl)};status=${response.status};ok=${response.ok};contentType=${response.headers.get('content-type') ?? 'unknown'}`,
        );
        if (response.ok) {
            documents.push(
                new DOMParser().parseFromString(
                    await response.text(),
                    'text/html',
                ),
            );
        }
    }
    for (const document of documents) {
        for (const candidate of collectCodeforcesCandidates(document)) {
            if (candidateMatchesRequest(candidate, request, attemptedAtMs)) {
                unique.set(candidate.submissionId, candidate);
            }
        }
    }
    diagnostic?.(
        'codeforces_candidates_merged',
        `count=${unique.size};candidates=${candidateSummary([...unique.values()], attemptedAtMs)}`,
    );

    const verified: CodeforcesSubmissionCandidate[] = [];
    for (const candidate of [...unique.values()].slice(
        0,
        MAX_RECOVERY_CANDIDATES,
    )) {
        const detail = await fetchStatusPage(candidate.detailUrl, {
            credentials: 'include',
            cache: 'no-store',
        });
        if (!detail.ok) {
            diagnostic?.(
                'codeforces_candidate_detail',
                `submissionId=${candidate.submissionId};status=${detail.status};ok=false`,
            );
            continue;
        }
        const parsed = new DOMParser().parseFromString(
            await detail.text(),
            'text/html',
        );
        const source = parsed.querySelector(
            '#program-source-text',
        )?.textContent;
        if (source === null || source === undefined) {
            diagnostic?.(
                'codeforces_candidate_detail',
                `submissionId=${candidate.submissionId};status=${detail.status};source=missing;title=${parsed.title.slice(0, 120)}`,
            );
            continue;
        }
        const sourceMatches =
            (await hashCanonicalSource(source)) === request.sourceHash;
        diagnostic?.(
            'codeforces_candidate_detail',
            `submissionId=${candidate.submissionId};status=${detail.status};sourceLength=${source.length};sourceHashMatch=${sourceMatches}`,
        );
        if (sourceMatches) {
            verified.push(candidate);
        }
    }
    diagnostic?.(
        'codeforces_source_verification',
        `verified=${verified.map((candidate) => candidate.submissionId).join(',') || 'none'}`,
    );
    if (verified.length !== 1) return null;
    const match = verified[0];
    return receiptFromCodeforcesCandidate(request, match);
};

const receiptFromCodeforcesCandidate = (
    request: SubmissionRequest,
    candidate: CodeforcesSubmissionCandidate,
): SubmissionReceipt => ({
    jobId: request.jobId,
    submissionId: candidate.submissionId,
    detailUrl: candidate.detailUrl,
});

const candidateSummary = (
    candidates: CodeforcesSubmissionCandidate[],
    attemptedAtMs: number,
): string =>
    candidates.length === 0
        ? 'none'
        : candidates
              .map((candidate) => {
                  const delta =
                      candidate.submittedAt !== undefined &&
                      Number.isFinite(attemptedAtMs)
                          ? `${candidate.submittedAt - attemptedAtMs}ms`
                          : 'unknown-time';
                  return `${candidate.submissionId}:${candidate.contestId}${candidate.index}:${candidate.languageLabel}:${delta}`;
              })
              .join('|');

const safeCodeforcesPath = (value?: string): string => {
    if (!value) return 'unknown';
    try {
        const url = new URL(value, 'https://codeforces.com');
        return `${url.origin}${url.pathname}`;
    } catch {
        return 'invalid-url';
    }
};

const isCodeforcesOwnStatusPage = (
    request: SubmissionRequest,
    value?: string,
): boolean => {
    if (!value) return false;
    try {
        const url = new URL(value);
        const contestId = request.problem.contestId ?? '';
        return (
            url.pathname === `/contest/${contestId}/my` ||
            url.pathname === `/gym/${contestId}/my` ||
            (url.pathname.startsWith('/problemset/status') &&
                url.searchParams.get('my') === 'on')
        );
    } catch {
        return false;
    }
};

export const codeforcesCandidatesFromApi = (
    payload: unknown,
    request: SubmissionRequest,
): CodeforcesSubmissionCandidate[] => {
    const result = (payload as { status?: unknown; result?: unknown })?.result;
    if (
        (payload as { status?: unknown })?.status !== 'OK' ||
        !Array.isArray(result)
    )
        return [];
    const area = new URL(request.problem.url).pathname.startsWith('/gym/')
        ? 'gym'
        : 'contest';
    return result.flatMap((raw) => {
        const item = raw as Record<string, unknown>;
        const problem = item.problem as Record<string, unknown> | undefined;
        const id = item.id;
        const contestId = item.contestId ?? problem?.contestId;
        const index = problem?.index;
        const language = item.programmingLanguage;
        const created = item.creationTimeSeconds;
        if (
            (typeof id !== 'number' && typeof id !== 'string') ||
            (typeof contestId !== 'number' && typeof contestId !== 'string') ||
            typeof index !== 'string' ||
            typeof language !== 'string'
        )
            return [];
        return [
            {
                submissionId: String(id),
                contestId: String(contestId),
                index,
                languageLabel: language,
                submittedAt:
                    typeof created === 'number' ? created * 1000 : undefined,
                detailUrl: `https://codeforces.com/${area}/${contestId}/submission/${id}`,
            },
        ];
    });
};

const codeforcesRecoveryApiUrl = (
    request: SubmissionRequest,
    document: Document,
): string => {
    const handle = codeforcesProfileHandle(document);
    if (handle) {
        return `https://codeforces.com/api/user.status?handle=${encodeURIComponent(handle)}&from=1&count=30`;
    }
    return `https://codeforces.com/api/contest.status?contestId=${encodeURIComponent(request.problem.contestId ?? '')}&from=1&count=100`;
};

const codeforcesProfileHandle = (document: Document): string | undefined => {
    const profile = document.querySelector<HTMLAnchorElement>(
        '#header a[href*="/profile/"], a[href^="/profile/"], a[href*="codeforces.com/profile/"]',
    );
    const href = profile?.getAttribute('href');
    if (!href) return undefined;
    try {
        return (
            new URL(href, 'https://codeforces.com').pathname.match(
                /^\/profile\/([^/?#]+)/,
            )?.[1] ?? undefined
        );
    } catch {
        return undefined;
    }
};

export const collectCodeforcesCandidates = (
    document: Document,
): CodeforcesSubmissionCandidate[] =>
    Array.from(document.querySelectorAll<HTMLTableRowElement>('tr'))
        .map(parseCandidateRow)
        .filter(
            (candidate): candidate is CodeforcesSubmissionCandidate =>
                candidate !== null,
        );

export const candidateMatchesRequest = (
    candidate: CodeforcesSubmissionCandidate,
    request: SubmissionRequest,
    attemptedAtMs: number,
): boolean => {
    if (
        candidate.contestId !== request.problem.contestId ||
        candidate.index.toUpperCase() !== request.problem.index?.toUpperCase()
    ) {
        return false;
    }
    if (!languageLabelMatches(request.language, candidate.languageLabel)) {
        return false;
    }
    if (
        candidate.submittedAt !== undefined &&
        Number.isFinite(attemptedAtMs) &&
        Math.abs(candidate.submittedAt - attemptedAtMs) > RECOVERY_WINDOW_MS
    ) {
        return false;
    }
    return true;
};

export const canonicalizeSource = (source: string): string =>
    source.replace(/\r\n?/g, '\n');

export const hashCanonicalSource = async (source: string): Promise<string> => {
    const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(canonicalizeSource(source)),
    );
    return Array.from(new Uint8Array(digest))
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
};

const parseCandidateRow = (
    row: HTMLTableRowElement,
): CodeforcesSubmissionCandidate | null => {
    const submissionId = rowSubmissionId(row);
    const problemLink = Array.from(
        row.querySelectorAll<HTMLAnchorElement>('a'),
    ).find((link) =>
        /^\/(?:contest|gym)\/\d+\/problem\/[\w-]+|^\/problemset\/problem\/\d+\/[\w-]+/.test(
            linkPath(link),
        ),
    );
    const problemPath = problemLink ? linkPath(problemLink) : '';
    const problem = problemPath.match(
        /^\/(?:contest|gym)\/(\d+)\/problem\/([\w-]+)|^\/problemset\/problem\/(\d+)\/([\w-]+)/,
    );
    const contestId = problem?.[1] ?? problem?.[3];
    const index = problem?.[2] ?? problem?.[4];
    if (!submissionId || !contestId || !index) return null;
    const cells = Array.from(row.querySelectorAll<HTMLTableCellElement>('td'));
    const languageLabel =
        row
            .querySelector<HTMLElement>('.program-type, [data-program-type]')
            ?.textContent?.trim() ??
        cells[4]?.textContent?.trim() ??
        '';
    const submissionLink = Array.from(
        row.querySelectorAll<HTMLAnchorElement>('a'),
    ).find((link) => linkPath(link).endsWith(`/submission/${submissionId}`));
    const area = problemPath.startsWith('/gym/') ? 'gym' : 'contest';
    const timeElement = row.querySelector<HTMLElement>(
        '[data-time], time, .format-time',
    );
    return {
        submissionId,
        contestId,
        index,
        languageLabel,
        submittedAt: parseCodeforcesTime(timeElement),
        detailUrl:
            absoluteCodeforcesHref(submissionLink) ??
            `https://codeforces.com/${area}/${contestId}/submission/${submissionId}`,
    };
};

const rowSubmissionId = (row: HTMLTableRowElement): string | undefined =>
    row.dataset.submissionId ??
    row.getAttribute('data-entityId') ??
    Array.from(row.querySelectorAll<HTMLAnchorElement>('a'))
        .map((link) => linkPath(link).match(/\/submission\/(\d+)/)?.[1])
        .find(Boolean);

const linkPath = (link: HTMLAnchorElement): string => {
    const href = link.getAttribute('href') ?? link.href ?? '';
    try {
        return new URL(href, 'https://codeforces.com').pathname;
    } catch {
        return href.split(/[?#]/, 1)[0];
    }
};

const absoluteCodeforcesHref = (
    link: HTMLAnchorElement | undefined,
): string | undefined => {
    if (!link) return undefined;
    try {
        return new URL(
            link.getAttribute('href') ?? link.href,
            'https://codeforces.com',
        ).href;
    } catch {
        return undefined;
    }
};

export const parseCodeforcesTime = (
    element: HTMLElement | null,
): number | undefined => {
    if (!element) return undefined;
    const raw =
        element.dataset.time ??
        element.getAttribute('datetime') ??
        element.getAttribute('title') ??
        element.textContent ??
        '';
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) {
        return numeric < 10_000_000_000 ? numeric * 1000 : numeric;
    }
    const codeforcesLocal = raw
        .trim()
        .match(
            /^([A-Za-z]{3})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/,
        );
    if (codeforcesLocal) {
        const [, month, day, year, hour, minute, second = '0'] =
            codeforcesLocal;
        const local = new Date(
            `${month} ${day}, ${year} ${hour}:${minute}:${second}`,
        ).getTime();
        if (Number.isFinite(local)) return local;
    }
    const parsed = Date.parse(raw.replace(/(\d{2}:\d{2})$/, '$1 UTC'));
    return Number.isFinite(parsed) ? parsed : undefined;
};

const languageLabelMatches = (language: LanguageId, label: string): boolean =>
    Boolean(selectLanguageOption(language, [{ value: 'candidate', label }]));

const codeforcesStatusUrl = (request: SubmissionRequest): string => {
    const source = new URL(request.problem.url);
    if (source.pathname.startsWith('/gym/')) {
        return `https://codeforces.com/gym/${request.problem.contestId}/my`;
    }
    if (source.pathname.startsWith('/contest/')) {
        return `https://codeforces.com/contest/${request.problem.contestId}/my`;
    }
    return 'https://codeforces.com/problemset/status?my=on';
};
