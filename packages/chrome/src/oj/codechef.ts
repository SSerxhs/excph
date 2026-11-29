import {
    selectLanguageOption,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import { fetchStatusPage, parseBytes, wait } from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

type CodeChefLanguage = {
    id?: string | number;
    short_name?: string;
    short_qualified_name?: string;
    full_name?: string;
    version?: string;
};

export class CodeChefAdapter implements OjAdapter {
    public readonly id = 'codechef' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'www.codechef.com' ||
            url.hostname === 'codechef.com'
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        const origin = new URL(request.problem.url).origin;
        const path = request.problem.contestId
            ? `/${encodeURIComponent(request.problem.contestId)}/problems/${encodeURIComponent(request.problem.id)}`
            : `/problems/${encodeURIComponent(request.problem.id)}`;
        return new URL(path, origin).href;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const identity = codeChefIdentity(context.location.href);
        if (!identity) return [];
        const response = await fetch(
            codeChefApiUrl(
                context.location.origin,
                `/api/ide/${identity.contestCode}/languages/${identity.problemCode}`,
            ),
            {
                credentials: 'include',
                cache: 'no-store',
                headers: codeChefHeaders(context.document),
            },
        );
        if (!response.ok) throw codeChefHttpError(response.status);
        const payload = (await response.json()) as {
            languages?: CodeChefLanguage[];
        };
        const options = codeChefLanguageOptions(payload.languages);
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
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!language)
            throw new Error(
                'language_unavailable: CodeChef 当前不支持这种语言。',
            );
        const csrf = extractCodeChefCsrfToken(context.document);
        if (!csrf) {
            throw new Error(
                'adapter_outdated: 未找到 CodeChef 的 CSRF 令牌（阶段：csrf）',
            );
        }
        const form = new FormData();
        form.append('sourceCode', request.sourceCode);
        form.append('language', language.value);
        form.append('problemCode', request.problem.id);
        form.append('contestCode', request.problem.contestId ?? 'PRACTICE');
        let response: Response;
        await context.assertCanCommit?.();
        try {
            response = await fetch(
                codeChefApiUrl(context.location.origin, '/api/ide/submit'),
                {
                    method: 'POST',
                    credentials: 'include',
                    headers: codeChefHeaders(context.document),
                    body: form,
                },
            );
        } catch {
            // The response can be lost after CodeChef accepted the POST. The
            // retained attempt must enter hash-verified recovery, never POST
            // the same source a second time.
            return null;
        }
        if (response.status >= 500) return null;
        if (!response.ok) throw codeChefHttpError(response.status);
        const payload = (await response.json()) as Record<string, unknown>;
        const failure = codeChefPayloadFailure(payload);
        if (failure) throw new Error(`submit_failed: ${failure}`);
        return parseCodeChefReceipt(payload, request, context.location.origin);
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        const id = context.location.pathname.match(
            /^\/viewsolution\/(\d+)/i,
        )?.[1];
        return id
            ? codeChefReceipt(request, id, context.location.origin)
            : null;
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
        attemptedAt: string,
    ): Promise<SubmissionReceipt | null> {
        for (let attempt = 0; attempt < 15; attempt += 1) {
            const receipt = await recoverCodeChefReceiptOnce(
                request,
                context.location.origin,
                attemptedAt,
                context.document,
            );
            if (receipt) return receipt;
            await wait(500);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 300; attempt += 1) {
            const url = codeChefApiUrl(
                context.location.origin,
                `/api/ide/submit?solution_id=${encodeURIComponent(receipt.submissionId)}`,
            );
            const response = await fetchStatusPage(url, {
                credentials: 'include',
                cache: 'no-store',
                headers: codeChefHeaders(context.document),
            });
            if (!response.ok) throw codeChefHttpError(response.status);
            const event = parseCodeChefResult(
                (await response.json()) as Record<string, unknown>,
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
            await wait(1000);
        }
        throw new Error('verdict_timeout');
    }
}

const codeChefApiUrl = (origin: string, path: string): string =>
    new URL(path, origin).href;

const codeChefIdentity = (
    input: string,
): { problemCode: string; contestCode: string } | null => {
    const url = new URL(input);
    const course = url.pathname.match(
        /^\/practice\/course\/[^/]+\/([^/]+)\/(?:problems|submit)\/([^/]+)/i,
    );
    const contest = url.pathname.match(
        /^\/(?:contests\/)?([^/]+)\/(?:problems|submit)\/([^/]+)/i,
    );
    const standard = url.pathname.match(/^\/(?:problems|submit)\/([^/]+)/i);
    if (course) return { problemCode: course[2], contestCode: course[1] };
    if (contest) return { problemCode: contest[2], contestCode: contest[1] };
    if (standard) return { problemCode: standard[1], contestCode: 'PRACTICE' };
    return null;
};

export const extractCodeChefCsrfToken = (document: Document): string | null => {
    const meta = document.querySelector<HTMLMetaElement>(
        'meta[name="csrf-token"], meta[name="x-csrf-token"]',
    )?.content;
    if (meta?.trim()) return meta.trim();
    for (const script of Array.from(
        document.querySelectorAll<HTMLScriptElement>('script'),
    )) {
        const match = (script.textContent ?? '').match(
            /window\.csrfToken\s*=\s*["']([^"']+)["']/,
        );
        if (match?.[1]) return match[1];
    }
    return null;
};

const codeChefHeaders = (document: Document): HeadersInit => {
    const csrf = extractCodeChefCsrfToken(document);
    return {
        'X-Requested-With': 'XMLHttpRequest',
        ...(csrf ? { 'x-csrf-token': csrf } : {}),
    };
};

export const codeChefLanguageOptions = (
    languages: CodeChefLanguage[] | undefined,
): LanguageOption[] =>
    (languages ?? []).flatMap((language) => {
        const value = String(language.id ?? '');
        if (!/^\d+$/.test(value)) return [];
        const label = [
            language.short_name,
            language.short_qualified_name,
            language.full_name,
            language.version,
        ]
            .filter(Boolean)
            .join(' ');
        return label ? [{ value, label }] : [];
    });

const codeChefPayloadFailure = (
    payload: Record<string, unknown>,
): string | null => {
    if (payload.status !== 'error') return null;
    const errors = payload.errors;
    if (Array.isArray(errors)) return errors.map(String).join(', ');
    return String(
        payload.message ?? errors ?? 'CodeChef rejected the submission',
    );
};

const codeChefHttpError = (status: number): Error => {
    if (status === 401 || status === 403) {
        return new Error(
            `submit_failed: CodeChef 拒绝了提交请求（状态码 ${status}）。`,
        );
    }
    if (status === 429)
        return new Error('rate_limited: CodeChef 暂时限制提交，请稍后再试。');
    return new Error(`status_http_${status}`);
};

const codeChefReceipt = (
    request: SubmissionRequest,
    submissionId: string,
    origin: string,
): SubmissionReceipt => ({
    jobId: request.jobId,
    submissionId,
    detailUrl: codeChefApiUrl(origin, `/viewsolution/${submissionId}`),
});

export const parseCodeChefReceipt = (
    payload: Record<string, unknown>,
    request: SubmissionRequest,
    origin: string,
): SubmissionReceipt | null => {
    const id = String(
        payload.upid ?? payload.submission_id ?? payload.id ?? '',
    );
    return /^\d+$/.test(id) ? codeChefReceipt(request, id, origin) : null;
};

const resultLabels: Record<string, string> = {
    wait: 'Submission Queued',
    accepted: 'Accepted',
    partial_accepted: 'Partially Accepted',
    wrong: 'Wrong Answer',
    compile: 'Compilation Error',
    runtime: 'Runtime Error',
    time: 'Time Limit Exceeded',
    limit: 'Submission Limit Reached',
    error: 'Internal Error',
    server_errors: 'Internal Error',
    score: 'Score Error',
    judge_error: 'Internal Error',
    problem_error: 'Internal Error',
    'ajax-failure': 'Network Error',
};

const firstNonEmptyCodeChefText = (...values: unknown[]): string => {
    for (const value of values) {
        if (typeof value !== 'string') continue;
        const text = value.trim();
        if (text) return text;
    }
    return '';
};

const codeChefNumber = (value: unknown): number | undefined => {
    if (value === null || value === undefined || value === '') return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
};

const parseCodeChefMemory = (value: unknown): number | undefined => {
    if (typeof value === 'string') {
        const shorthand = value.trim().match(/^([\d.]+)\s*([KMG])$/i);
        if (shorthand) {
            const amount = Number(shorthand[1]);
            const unit = shorthand[2].toUpperCase();
            return Math.round(
                amount *
                    (unit === 'G'
                        ? 1024 ** 3
                        : unit === 'M'
                          ? 1024 ** 2
                          : 1024),
            );
        }
        return parseBytes(value);
    }
    // The submissions-list API reports memory in KiB. The live submit API
    // normally reports a unit-bearing `mem` string; do not guess bare `mem`.
    return undefined;
};

export const parseCodeChefResult = (
    payload: Record<string, unknown>,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const resultCode = String(
        payload.result_code ?? payload.resultCode ?? '',
    ).toLowerCase();
    if (!resultCode) return null;
    const judging = /^(?:wait|pending|queued|running|judging)$/.test(
        resultCode,
    );
    const accepted = resultCode === 'accepted';
    const seconds = codeChefNumber(payload.time);
    // CodeChef commonly returns custom__message: "". Its own frontend uses
    // logical OR here, so an empty custom message must not hide the canonical
    // result-code label (for example `wrong` -> `Wrong Answer`).
    const verdict = firstNonEmptyCodeChefText(
        payload.custom__message,
        payload.result_description,
        resultLabels[resultCode],
        resultCode,
    );
    const score = codeChefNumber(payload.score);
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state: judging ? 'judging' : accepted ? 'accepted' : 'rejected',
        submissionId: receipt.submissionId,
        verdict,
        score: !judging ? score : undefined,
        timeMs:
            !judging && seconds !== undefined
                ? Math.round(seconds * 1000)
                : undefined,
        memoryBytes: judging
            ? undefined
            : parseCodeChefMemory(payload.mem ?? payload.memory),
        detailUrl: receipt.detailUrl,
    };
};

type CodeChefSubmission = {
    id?: string | number;
    submission_id?: string | number;
    submission_date?: string | number;
    language?: string;
};

export const recoverCodeChefReceiptOnce = async (
    request: SubmissionRequest,
    origin: string,
    attemptedAt: string,
    document: Document,
): Promise<SubmissionReceipt | null> => {
    const attemptedAtMs = Date.parse(attemptedAt);
    if (!Number.isFinite(attemptedAtMs)) return null;
    const contest = request.problem.contestId ?? 'PRACTICE';
    const response = await fetchStatusPage(
        codeChefApiUrl(
            origin,
            `/api/problems/my-submissions/${encodeURIComponent(contest)}/${encodeURIComponent(request.problem.id)}`,
        ),
        {
            credentials: 'include',
            cache: 'no-store',
            headers: codeChefHeaders(document),
        },
        { maxRetries: 2 },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as {
        submissions?: CodeChefSubmission[];
    };
    const candidates = (payload.submissions ?? []).filter((candidate) => {
        const submittedAt = parseCodeChefTimestamp(candidate.submission_date);
        return (
            submittedAt !== undefined &&
            submittedAt >= attemptedAtMs - 2 * 60 * 1000 &&
            submittedAt <= attemptedAtMs + 10 * 60 * 1000 &&
            Boolean(
                selectLanguageOption(request.language, [
                    { value: 'candidate', label: candidate.language ?? '' },
                ]),
            )
        );
    });
    for (const candidate of candidates.slice(0, 20)) {
        const id = String(candidate.id ?? candidate.submission_id ?? '');
        if (!/^\d+$/.test(id)) continue;
        const detail = await fetchStatusPage(
            codeChefApiUrl(origin, `/api/submission-code/${id}`),
            {
                credentials: 'include',
                cache: 'no-store',
                headers: codeChefHeaders(document),
            },
            { maxRetries: 1 },
        );
        if (!detail.ok) continue;
        const codePayload = (await detail.json()) as {
            data?: { code?: string };
            code?: string;
        };
        const source = codePayload.data?.code ?? codePayload.code;
        if (
            typeof source === 'string' &&
            (await codeChefSourceMatchesHash(source, request.sourceHash))
        ) {
            return codeChefReceipt(request, id, origin);
        }
    }
    return null;
};

export const parseCodeChefTimestamp = (
    value: string | number | undefined,
): number | undefined => {
    if (typeof value === 'number' && Number.isFinite(value))
        return value < 10_000_000_000 ? value * 1000 : value;
    if (typeof value !== 'string' || !value.trim()) return undefined;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
};

export const codeChefSourceMatchesHash = async (
    source: string,
    expectedHash: string,
): Promise<boolean> =>
    (await hashCodeChefSource(source.replace(/\r\n?/g, '\n'))) === expectedHash;

const hashCodeChefSource = async (source: string): Promise<string> => {
    const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(source),
    );
    return Array.from(new Uint8Array(digest))
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
};
