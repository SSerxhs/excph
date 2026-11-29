import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import { parseBytes, parseMilliseconds, selectOptions, wait } from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

type JisuankeProblem = {
    problemId?: number | string;
    language?: unknown;
};

type JisuankeFile = {
    name?: string;
    code?: string;
    locks?: unknown;
    placeholders?: unknown;
    [key: string]: unknown;
};

export class JisuankeAdapter implements OjAdapter {
    public readonly id = 'jisuanke' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'www.jisuanke.com' ||
            url.hostname === 'jisuanke.com'
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        return new URL(
            `/problem/${encodeURIComponent(request.problem.id)}`,
            request.problem.url,
        ).href;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const select = context.document.querySelector<HTMLSelectElement>(
            'select[name*="language" i], select[id*="language" i]',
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
        const problem = await fetchJisuankeProblem(request.problem.id);
        const problemId = String(problem.problemId ?? '');
        if (!/^\d+$/.test(problemId)) {
            throw new Error(
                'adapter_outdated: 计蒜客题目接口未返回 problemId (stage=problem)',
            );
        }
        const apiLanguages = collectJisuankeLanguages(problem.language);
        const options =
            apiLanguages.length > 0
                ? apiLanguages
                : await this.loadLanguages(context);
        this.languageCache = updateLanguageCache(this.languageCache, options);
        const language = this.selectLanguage(
            request.language,
            options,
            request.languagePreferences,
        );
        if (!language) {
            throw new Error('language_unavailable: 计蒜客当前不支持这种语言。');
        }
        const filesPayload = await jisuankeJson(
            `/api/problem/files?problemId=${encodeURIComponent(problemId)}&language=${encodeURIComponent(language.value)}`,
        );
        const files = Array.isArray(filesPayload)
            ? (filesPayload as JisuankeFile[])
            : [];
        const sourceIndex = preferredSourceFile(files, request.language);
        if (sourceIndex < 0) {
            throw new Error(
                'unsupported_problem_type: 计蒜客没有提供可写入的单文件源码模板。',
            );
        }
        const submittedFiles = files.map((file, index) => ({
            name: file.name,
            code:
                index === sourceIndex ? request.sourceCode : (file.code ?? ''),
            locks: file.locks,
            placeholders: file.placeholders,
        }));
        let payload: unknown;
        await context.assertCanCommit?.();
        try {
            payload = await jisuankeJson('/api/problem/solve/submit', {
                method: 'POST',
                body: JSON.stringify({
                    problemId: Number(problemId),
                    language: language.value,
                    files: submittedFiles,
                }),
            });
        } catch (error) {
            const message = String(error);
            if (/401|unauthorized/i.test(message)) {
                throw new Error(
                    'submit_failed: 计蒜客拒绝了提交请求（认证状态异常）。',
                );
            }
            throw error;
        }
        const key = extractSolveResultKey(payload);
        if (!key) {
            throw new Error(
                'adapter_outdated: 计蒜客提交接口未返回 solveResultKey (stage=receipt)',
            );
        }
        return {
            jobId: request.jobId,
            submissionId: key,
            detailUrl: this.resolveSubmitUrl(request),
        };
    }

    public findReceipt(): SubmissionReceipt | null {
        // The SPA keeps the exact result key in memory rather than the URL.
        return null;
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        _context: SubmitContext,
        attemptedAt: string,
    ): Promise<SubmissionReceipt | null> {
        const attemptedAtMs = Date.parse(attemptedAt);
        if (!Number.isFinite(attemptedAtMs)) return null;
        const problem = await fetchJisuankeProblem(request.problem.id);
        const problemId = String(problem.problemId ?? '');
        if (!/^\d+$/.test(problemId)) return null;
        const listPayload = await jisuankeJson(
            `/api/problem/submissions?problemId=${encodeURIComponent(problemId)}&page=1`,
        );
        const submissions = Array.isArray(
            (listPayload as { submissions?: unknown[] } | null)?.submissions,
        )
            ? ((listPayload as { submissions: Record<string, unknown>[] })
                  .submissions ?? [])
            : [];
        const verified: SubmissionReceipt[] = [];
        for (const item of submissions.slice(0, 10)) {
            const hashId = String(item.hashId ?? '');
            const submittedAt = Date.parse(
                String(item.createdAt ?? item.submittedAt ?? item.time ?? ''),
            );
            if (
                !hashId ||
                !Number.isFinite(submittedAt) ||
                submittedAt < attemptedAtMs - 2 * 60_000 ||
                submittedAt > attemptedAtMs + 10 * 60_000
            ) {
                continue;
            }
            const detail = (await jisuankeJson(
                `/api/challenge/submission?hashId=${encodeURIComponent(hashId)}`,
            )) as { currentCode?: { code?: string; language?: string } };
            const code = detail.currentCode?.code;
            const detailLanguage = detail.currentCode?.language;
            if (
                typeof code === 'string' &&
                typeof detailLanguage === 'string' &&
                selectLanguageOption(request.language, [
                    { value: detailLanguage, label: detailLanguage },
                ]) &&
                (await hashSource(code)) === request.sourceHash
            ) {
                verified.push({
                    jobId: request.jobId,
                    submissionId: hashId,
                    detailUrl: this.resolveSubmitUrl(request),
                });
            }
        }
        return verified.length === 1 ? verified[0] : null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
        _context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 600; attempt += 1) {
            const payload = (await jisuankeJson(
                `/api/problem/solve/result?solveResultKey=${encodeURIComponent(receipt.submissionId)}`,
            )) as Record<string, unknown>;
            const event = parseJisuankeResult(payload, receipt);
            if (event) {
                const signature = JSON.stringify(event);
                if (signature !== previous) {
                    previous = signature;
                    yield event;
                }
                if (event.state !== 'judging') return;
            }
            await wait(750);
        }
        throw new Error('verdict_timeout');
    }
}

const fetchJisuankeProblem = async (
    problemIdentifier: string,
): Promise<JisuankeProblem> => {
    const payload = (await jisuankeJson(
        `/api/problem?problemIdentifier=${encodeURIComponent(problemIdentifier)}`,
    )) as { problem?: JisuankeProblem };
    if (!payload?.problem) {
        throw new Error(
            'adapter_outdated: 计蒜客题目接口响应无效 (stage=problem)',
        );
    }
    return payload.problem;
};

const xsrfToken = (): string | undefined => {
    const raw = document.cookie
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('XSRF-TOKEN='))
        ?.slice('XSRF-TOKEN='.length);
    if (!raw) return undefined;
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
};

const jisuankeJson = async (
    path: string,
    init: RequestInit = {},
): Promise<unknown> => {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json, text/plain, */*');
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (init.body) headers.set('Content-Type', 'application/json');
    const token = xsrfToken();
    if (token) headers.set('X-XSRF-TOKEN', token);
    const response = await fetch(new URL(path, location.origin), {
        ...init,
        headers,
        credentials: 'include',
        cache: 'no-store',
    });
    if (!response.ok) {
        const text = (await response.text()).slice(0, 200);
        throw new Error(`jisuanke_http_${response.status}: ${text}`);
    }
    const text = await response.text();
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return text;
    }
};

export const collectJisuankeLanguages = (raw: unknown): LanguageOption[] => {
    if (Array.isArray(raw)) {
        return raw.flatMap((entry) => {
            if (typeof entry === 'string') {
                return [{ value: entry, label: entry }];
            }
            if (!entry || typeof entry !== 'object') return [];
            const value = String(
                (entry as Record<string, unknown>).value ??
                    (entry as Record<string, unknown>).id ??
                    (entry as Record<string, unknown>).language ??
                    '',
            );
            const label = String(
                (entry as Record<string, unknown>).label ??
                    (entry as Record<string, unknown>).name ??
                    (entry as Record<string, unknown>).text ??
                    value,
            );
            return value ? [{ value, label }] : [];
        });
    }
    if (raw && typeof raw === 'object') {
        return Object.entries(raw as Record<string, unknown>).map(
            ([value, label]) => ({ value, label: String(label ?? value) }),
        );
    }
    return [];
};

const preferredSourceFile = (
    files: JisuankeFile[],
    language: SubmissionRequest['language'],
): number => {
    const pattern =
        language === 'cpp'
            ? /\.(?:cpp|cc|cxx)$/i
            : language === 'python'
              ? /\.py$/i
              : /\.rs$/i;
    const matching = files.findIndex((file) => pattern.test(file.name ?? ''));
    return matching >= 0 ? matching : files.length === 1 ? 0 : -1;
};

const extractSolveResultKey = (payload: unknown): string | null => {
    if (typeof payload === 'string' || typeof payload === 'number') {
        const value = String(payload).trim();
        return value && !/[<>]/.test(value) ? value : null;
    }
    if (!payload || typeof payload !== 'object') return null;
    const value = String(
        (payload as Record<string, unknown>).solveResultKey ??
            (payload as Record<string, unknown>).key ??
            (payload as Record<string, unknown>).hashId ??
            '',
    );
    return value || null;
};

const finiteNumber = (...values: unknown[]): number | undefined => {
    for (const value of values) {
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return numeric;
    }
    return undefined;
};

export const parseJisuankeResult = (
    payload: Record<string, unknown>,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const status = String(payload.status ?? '').trim();
    if (!status) return null;
    const judging = /^(?:pending|running)$/i.test(status);
    const extra =
        payload.extra && typeof payload.extra === 'object'
            ? (payload.extra as Record<string, unknown>)
            : {};
    const usedTime = finiteNumber(
        payload.usedTime,
        payload.time,
        extra.usedTime,
    );
    const usedMemory = finiteNumber(
        payload.usedMemory,
        payload.memory,
        extra.usedMemory,
    );
    const timeMs =
        usedTime ??
        (typeof payload.time === 'string'
            ? parseMilliseconds(payload.time)
            : undefined);
    const memoryBytes =
        usedMemory !== undefined
            ? Math.round(usedMemory * 1024)
            : typeof payload.memory === 'string'
              ? parseBytes(payload.memory)
              : undefined;
    const normalized = normalizeVerdict(status);
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state: judging
            ? 'judging'
            : normalized === 'accepted'
              ? 'accepted'
              : 'rejected',
        submissionId: receipt.submissionId,
        verdict: status,
        score: judging ? undefined : finiteNumber(payload.score, extra.score),
        timeMs: judging ? undefined : timeMs,
        memoryBytes: judging ? undefined : memoryBytes,
        detailUrl: receipt.detailUrl,
    };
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
