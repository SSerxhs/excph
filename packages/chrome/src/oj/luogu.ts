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

export class LuoguAdapter implements OjAdapter {
    public readonly id = 'luogu' as const;
    private languageCache?: LanguageCacheEntry;
    private o2LanguageValues = new Set<string>();

    public matches(url: URL): boolean {
        return (
            url.hostname === 'www.luogu.com.cn' ||
            url.hostname === 'luogu.com.cn'
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        return request.problem.contestId
            ? `https://www.luogu.com.cn/contest/${request.problem.contestId}/problem/${request.problem.id}`
            : `https://www.luogu.com.cn/problem/${request.problem.id}`;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const page = readLuoguPageContext(context.document);
        const response = await fetch('/_lfe/config', {
            credentials: 'include',
            cache: 'no-store',
            headers: { 'x-lentille-request': 'content-only' },
        });
        if (!response.ok)
            throw new Error(`language_config_http_${response.status}`);
        const config = await response.json();
        const options = luoguLanguageOptions(
            config,
            page?.problem?.acceptLanguages ?? [],
        );
        this.o2LanguageValues = luoguO2LanguageValues(config);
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
            throw new Error('language_unavailable: 洛谷当前不支持此语言。');
        const csrf = context.document
            .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
            ?.getAttribute('content');
        if (!csrf)
            throw new Error(
                'adapter_outdated: 没有找到洛谷提交令牌，网页结构可能已经变化。',
            );
        const enableO2 = this.o2LanguageValues.has(language.value) ? 1 : 0;
        const transport = await submitLuoguRequest(
            request,
            context,
            Number(language.value),
            enableO2,
            csrf,
        );
        const result = transport.payload as Record<string, unknown> | null;
        const payload =
            result?.data && typeof result.data === 'object'
                ? (result.data as Record<string, unknown>)
                : result;
        const applicationStatus =
            typeof result?.status === 'number' ? result.status : 200;
        const submissionId = parseLuoguSubmissionId(payload?.rid);
        if (!transport.ok || applicationStatus !== 200 || !submissionId) {
            if (isLuoguCaptchaChallenge(result)) {
                const staged = await stageLuoguOfficialSubmission(
                    request,
                    Number(language.value),
                );
                throw new Error(
                    staged.ok
                        ? `needs_user_action: 源码与语言已填入洛谷官方提交页，请完成页面中的验证；成功后 exCPH 会继续跟踪。`
                        : `needs_user_action: 洛谷要求完成提交验证，但打开官方验证界面失败：${staged.error ?? describeLuoguFailure(transport)}`,
                );
            }
            throw new Error(
                `submit_http_${transport.status}: ${describeLuoguFailure(transport)}`,
            );
        }
        const detailUrl = `https://www.luogu.com.cn/record/${submissionId}`;
        return {
            jobId: request.jobId,
            submissionId,
            detailUrl,
        };
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        return findLuoguReceipt(request, context.document, context.location);
    }

    public async *observe(
        receipt: SubmissionReceipt,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        for (let attempt = 0; attempt < 180; attempt += 1) {
            const response = await fetchStatusPage(receipt.detailUrl, {
                credentials: 'include',
                cache: 'no-store',
                headers: {
                    accept: 'application/json',
                    'x-lentille-request': 'content-only',
                },
            });
            if (!response.ok) throw new Error(`status_http_${response.status}`);
            const event = parseLuoguRecordResponse(
                await response.text(),
                receipt,
            );
            yield event;
            if (event.state !== 'judging') return;
            await wait(2000);
        }
        throw new Error('verdict_timeout');
    }
}

export const parseLuoguSubmissionId = (value: unknown): string | null => {
    const text =
        typeof value === 'number' && Number.isSafeInteger(value)
            ? String(value)
            : typeof value === 'string'
              ? value.trim()
              : '';
    return /^[1-9]\d*$/.test(text) ? text : null;
};

const LUOGU_RECORD_STATUS: Record<
    number,
    { verdict: string; state: 'judging' | 'accepted' | 'rejected' }
> = {
    0: { verdict: 'Waiting', state: 'judging' },
    1: { verdict: 'Judging', state: 'judging' },
    2: { verdict: 'Compile Error', state: 'rejected' },
    3: { verdict: 'Output Limit Exceeded', state: 'rejected' },
    4: { verdict: 'Memory Limit Exceeded', state: 'rejected' },
    5: { verdict: 'Time Limit Exceeded', state: 'rejected' },
    6: { verdict: 'Wrong Answer', state: 'rejected' },
    7: { verdict: 'Runtime Error', state: 'rejected' },
    11: { verdict: 'Unknown Error', state: 'rejected' },
    12: { verdict: 'Accepted', state: 'accepted' },
    14: { verdict: 'Unaccepted', state: 'rejected' },
};

export const parseLuoguRecordResponse = (
    body: string,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> => {
    let payload: unknown;
    try {
        payload = JSON.parse(body);
    } catch {
        const document = new DOMParser().parseFromString(body, 'text/html');
        const context = document.querySelector<HTMLScriptElement>(
            'script#lentille-context[type="application/json"], script[data-cph-context]',
        )?.textContent;
        if (context) {
            try {
                payload = JSON.parse(context);
            } catch {
                payload = null;
            }
        }
        if (!payload) {
            const explicit = document
                .querySelector<HTMLElement>('[data-verdict]')
                ?.getAttribute('data-verdict');
            return {
                protocolVersion: 1,
                jobId: receipt.jobId,
                state: explicit ? normalizeVerdict(explicit) : 'judging',
                submissionId: receipt.submissionId,
                verdict: explicit || 'Judging',
                detailUrl: receipt.detailUrl,
            };
        }
    }
    const root =
        payload && typeof payload === 'object'
            ? (payload as Record<string, unknown>)
            : {};
    const data =
        root.data && typeof root.data === 'object'
            ? (root.data as Record<string, unknown>)
            : root;
    const currentData =
        data.currentData && typeof data.currentData === 'object'
            ? (data.currentData as Record<string, unknown>)
            : data;
    const record =
        currentData.record && typeof currentData.record === 'object'
            ? (currentData.record as Record<string, unknown>)
            : data.record && typeof data.record === 'object'
              ? (data.record as Record<string, unknown>)
              : currentData;
    const numericStatus = Number(record.status);
    const mapped = Number.isSafeInteger(numericStatus)
        ? LUOGU_RECORD_STATUS[numericStatus]
        : undefined;
    const textStatus =
        typeof record.status === 'string' ? record.status.trim() : '';
    const state =
        mapped?.state ??
        (textStatus ? normalizeVerdict(textStatus) : 'judging');
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict: mapped?.verdict ?? (textStatus || 'Judging'),
        detailUrl: receipt.detailUrl,
    };
};

const stageLuoguOfficialSubmission = async (
    request: SubmissionRequest,
    language: number,
): Promise<{ ok: boolean; error?: string }> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        return { ok: false, error: '浏览器后端不可用。' };
    }
    return chrome.runtime.sendMessage({
        type: 'cph-luogu-stage-official-submit',
        jobId: request.jobId,
        language,
    }) as Promise<{ ok: boolean; error?: string }>;
};

export const describeLuoguFailure = (
    transport: LuoguSubmitTransport,
): string => {
    const result =
        transport.payload && typeof transport.payload === 'object'
            ? (transport.payload as Record<string, unknown>)
            : null;
    const data =
        result?.data && typeof result.data === 'object'
            ? (result.data as Record<string, unknown>)
            : null;
    const values = [
        transport.error,
        result?.errorType,
        result?.errorMessage,
        result?.message,
        result?.code,
        data?.errorType,
        data?.errorMessage,
        data?.message,
        data?.code,
    ];
    const details = values
        .filter(
            (value): value is string | number =>
                typeof value === 'number' ||
                (typeof value === 'string' && value.trim().length > 0),
        )
        .map((value) => String(value).trim())
        .filter((value, index, all) => all.indexOf(value) === index)
        .join(' / ')
        .slice(0, 400);
    return details || '洛谷拒绝了提交请求，但没有返回可读的错误信息。';
};

export const isLuoguCaptchaChallenge = (payload: unknown): boolean => {
    if (!payload || typeof payload !== 'object') return false;
    const root = payload as Record<string, unknown>;
    const data =
        root.data && typeof root.data === 'object'
            ? (root.data as Record<string, unknown>)
            : root;
    const errorType = String(data.errorType ?? root.errorType ?? '');
    if (
        /(?:CaptchaNotMatchException|InvalidCaptchaException)$/i.test(errorType)
    ) {
        return true;
    }
    const message = [
        data.errorMessage,
        data.message,
        root.errorMessage,
        root.message,
    ]
        .filter((value) => typeof value === 'string')
        .join(' ');
    return /captcha|验证码|人机验证|安全验证/i.test(message);
};

type LuoguSubmitTransport = {
    ok: boolean;
    status: number;
    payload?: unknown;
    error?: string;
};

const submitLuoguRequest = async (
    request: SubmissionRequest,
    context: SubmitContext,
    language: number,
    enableO2: number,
    csrf: string,
): Promise<LuoguSubmitTransport> => {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        return chrome.runtime.sendMessage({
            type: 'cph-luogu-submit-main-world',
            jobId: request.jobId,
            language,
            enableO2,
        }) as Promise<LuoguSubmitTransport>;
    }
    const url = new URL(
        `/fe/api/problem/submit/${encodeURIComponent(request.problem.id)}`,
        context.location.href,
    );
    if (request.problem.contestId)
        url.searchParams.set('contestId', request.problem.contestId);
    const response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
            'content-type': 'application/json',
            'x-csrf-token': csrf,
            'x-requested-with': 'XMLHttpRequest',
            'x-lentille-request': 'content-only',
        },
        body: JSON.stringify({
            lang: language,
            code: request.sourceCode,
            enableO2,
        }),
    });
    return {
        ok: response.ok,
        status: response.status,
        payload: await response.json().catch(() => null),
    };
};

type LuoguPageContext = {
    user?: unknown;
    problem?: { acceptLanguages?: number[] };
};

export const readLuoguPageContext = (
    document: Document,
): LuoguPageContext | null => {
    const raw =
        document.querySelector<HTMLScriptElement>(
            '#lentille-context',
        )?.textContent;
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw) as {
            data?: LuoguPageContext;
            user?: unknown;
        };
        if (!parsed.data) return null;
        return {
            ...parsed.data,
            user: parsed.user !== undefined ? parsed.user : parsed.data.user,
        };
    } catch {
        return null;
    }
};

export const luoguLanguageOptions = (
    config: unknown,
    accepted: number[],
): LanguageOption[] => {
    if (!config || typeof config !== 'object') return [];
    const root = config as Record<string, unknown>;
    const languageMap = (root.CodeLanguage ?? root.codeLanguages) as
        Record<string, Record<string, unknown>> | undefined;
    if (!languageMap) return [];
    const acceptedSet = new Set(accepted.map(Number));
    return Object.entries(languageMap).flatMap(([key, value]) => {
        const id = Number(value.id ?? value.value ?? key);
        const name = value.name;
        return Number.isSafeInteger(id) &&
            typeof name === 'string' &&
            !value.disabled &&
            acceptedSet.has(id)
            ? [{ value: String(id), label: name }]
            : [];
    });
};

export const luoguO2LanguageValues = (config: unknown): Set<string> => {
    if (!config || typeof config !== 'object') return new Set();
    const root = config as Record<string, unknown>;
    const languageMap = (root.CodeLanguage ?? root.codeLanguages) as
        Record<string, Record<string, unknown>> | undefined;
    if (!languageMap) return new Set();
    return new Set(
        Object.entries(languageMap).flatMap(([key, value]) => {
            const id = Number(value.id ?? value.value ?? key);
            return Number.isSafeInteger(id) && value.canO2 ? [String(id)] : [];
        }),
    );
};

export const findLuoguReceipt = (
    request: SubmissionRequest,
    document: Document,
    location: Location,
): SubmissionReceipt | null => {
    const pathMatch = location.pathname.match(/\/record\/(\d+)/);
    const submissionId = pathMatch?.[1];
    if (!submissionId) return null;
    return {
        jobId: request.jobId,
        submissionId,
        detailUrl: `https://www.luogu.com.cn/record/${submissionId}`,
    };
};
