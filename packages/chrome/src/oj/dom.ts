import {
    parseResourceBytes,
    parseResourceMilliseconds,
    type LanguageOption,
} from '@cph/protocol';

export const parseBytes = parseResourceBytes;
export const parseMilliseconds = parseResourceMilliseconds;

export const setNativeValue = (
    element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
    value: string,
): void => {
    let prototype = Object.getPrototypeOf(element) as object | null;
    let setter: ((this: unknown, value: string) => void) | undefined;
    while (prototype && !setter) {
        setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        prototype = Object.getPrototypeOf(prototype) as object | null;
    }
    if (setter) setter.call(element, value);
    else {
        Object.defineProperty(element, 'value', {
            configurable: true,
            enumerable: true,
            writable: true,
            value,
        });
    }
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
};

export const selectOptions = (element: HTMLSelectElement): LanguageOption[] =>
    Array.from(element.options)
        .map((option) => ({
            value: option.value,
            label: option.textContent?.trim() ?? '',
        }))
        .filter((option) => option.value && option.label);

export const wait = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));

const retryAfterMilliseconds = (
    response: Response,
    attempt: number,
): number => {
    const value = response.headers.get('retry-after');
    if (value) {
        const seconds = Number(value);
        if (Number.isFinite(seconds))
            return Math.min(60_000, Math.max(1_000, seconds * 1000));
        const date = Date.parse(value);
        if (Number.isFinite(date))
            return Math.min(60_000, Math.max(1_000, date - Date.now()));
    }
    return Math.min(30_000, 2_000 * 2 ** Math.min(attempt, 4));
};

/** Fetch a verdict page without turning a temporary judge rate limit into a
 * failed submission. This only retries status reads; it never repeats submit. */
export const fetchStatusPage = async (
    input: RequestInfo | URL,
    init?: RequestInit,
    runtime: {
        fetch?: typeof fetch;
        sleep?: typeof wait;
        maxRetries?: number;
    } = {},
): Promise<Response> => {
    const fetcher = runtime.fetch ?? fetch;
    const sleep = runtime.sleep ?? wait;
    const maxRetries = runtime.maxRetries ?? 12;
    let networkFailures = 0;
    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
        let response: Response;
        try {
            response = await fetcher(input, init);
            networkFailures = 0;
        } catch (error) {
            networkFailures += 1;
            // A browser fetch can fail briefly while AtCoder redirects or a
            // Cloudflare edge connection is being replaced. Retry status
            // reads only; this helper is never used to repeat a submission.
            if (networkFailures >= Math.min(maxRetries, 4)) throw error;
            await sleep(Math.min(5_000, 500 * 2 ** (networkFailures - 1)));
            attempt -= 1;
            continue;
        }
        if (response.status !== 429) return response;
        await sleep(retryAfterMilliseconds(response, attempt));
    }
    throw new Error(
        'rate_limited: 评测网站仍在限制结果查询，请打开提交页查看最新结果。',
    );
};

export const findSubmitButton = (root: ParentNode): HTMLElement | null => {
    for (const selector of [
        'button[type="submit"]',
        'input[type="submit"]',
        '[data-submit]',
        '.submit',
    ]) {
        const candidate = root.querySelector<HTMLElement>(selector);
        if (candidate) return candidate;
    }
    return null;
};

/** Human-verification gates identified structurally rather than from broad
 * page text. Login state is deliberately not inferred here. */
export const pageExplicitUserAction = (document: Document): string | null => {
    if (
        /cerberus challenge/i.test(document.title) &&
        /protected by cerberus/i.test(document.body?.innerText ?? '')
    ) {
        return '请等待 Hydro 的 Cerberus 验证自动完成；若长时间不动，请切到当前标签页。';
    }
    if (document.querySelector('#challenge-running, #challenge-stage')) {
        return '请在当前浏览器标签页完成 Cloudflare 人机验证。';
    }
    const turnstileResponse = document.querySelector<HTMLInputElement>(
        'input[name="cf-turnstile-response"]',
    );
    // Solved widgets may remain in the DOM. A populated response means the
    // automatic challenge has completed and normal submission may continue.
    if (turnstileResponse?.value.trim()) return null;
    if (
        document.querySelector(
            [
                'iframe[src*="challenges.cloudflare.com"]',
                'iframe[src*="challenge-platform"]',
                '.cf-turnstile',
                '.cf-challenge',
                '[data-sitekey][class*="turnstile"]',
                'input[name="cf-turnstile-response"]',
            ].join(','),
        )
    ) {
        return '请在当前浏览器标签页完成 Cloudflare 人机验证。';
    }
    return null;
};

export const pageNeedsUserAction = (document: Document): string | null => {
    const explicit = pageExplicitUserAction(document);
    if (explicit) return explicit;
    const text = document.body?.innerText.toLowerCase() ?? '';
    if (/\u9a8c\u8bc1\u7801|\u5b89\u5168\u9a8c\u8bc1/.test(text)) {
        return '请在浏览器中完成验证码。';
    }
    if (/cloudflare|checking your browser|verify you are human/.test(text)) {
        return '请在浏览器中完成人机验证。';
    }
    if (/captcha|验证码|安全验证/.test(text)) {
        return '请在浏览器中完成验证码。';
    }
    return null;
};

export const pageSubmissionFailure = (
    document: Document,
): {
    code: string;
    message: string;
    retryable: boolean;
    userAction?: boolean;
} | null => {
    const text =
        document.body?.innerText ||
        document.body?.textContent ||
        document.documentElement?.textContent ||
        '';
    if (/Code length is improper!/i.test(text)) {
        return {
            code: 'invalid_source_length',
            message:
                'HDU 拒绝了源码长度，代码须大于 50 字节且不超过 65536 字节。',
            retryable: false,
        };
    }
    if (
        /题目不存在|找不到(?:该|此)?题目|problem (?:does not exist|not found|is unavailable)/i.test(
            text,
        )
    ) {
        return {
            code: 'problem_unavailable',
            message:
                '指定题目不可用，请更新关联的题目网址后重新提交。',
            retryable: false,
        };
    }
    if (/submitted exactly the same code|完全相同的代码|重复提交/i.test(text)) {
        return {
            code: 'duplicate_code',
            message: '评测网站拒绝了与此前相同的提交。',
            retryable: false,
        };
    }
    if (
        /too many submissions|submit again after|频繁|稍后再试|rate limit/i.test(
            text,
        )
    ) {
        return {
            code: 'rate_limited',
            message: '评测网站限制了提交频率，请稍后重试。',
            retryable: true,
        };
    }
    if (/not registered|must register|尚未报名|未报名|参加比赛后/i.test(text)) {
        return {
            code: 'contest_registration_required',
            message:
                '请先在此浏览器标签页报名比赛，再重新提交。',
            retryable: true,
            userAction: true,
        };
    }
    return null;
};
