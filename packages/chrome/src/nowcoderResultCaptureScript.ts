export {};

type CapturedResult = {
    status?: number | string;
    verdict?: string;
    desc?: string;
    memo?: string;
    time?: number | string;
    timeUsed?: number | string;
    memory?: number | string;
    memoryUsed?: number | string;
    judgeReplyDesc?: string;
    timeConsumption?: number | string;
    memoryConsumption?: number | string;
    rightCaseNum?: number | string;
    allCaseNum?: number | string;
    rightHundredRate?: number | string;
};

type NowcoderCapture = {
    receipt?: { submissionId: string };
    results: Record<string, CapturedResult>;
};

type CaptureWindow = Window & {
    __cphNowcoderCapture?: NowcoderCapture;
};

const page = window as CaptureWindow;

if (!page.__cphNowcoderCapture) {
    const state: NowcoderCapture = { results: {} };
    page.__cphNowcoderCapture = state;

    const submissionIdFrom = (
        value: Record<string, unknown>,
    ): string | undefined => {
        const data =
            value.data && typeof value.data === 'object'
                ? (value.data as Record<string, unknown>)
                : undefined;
        const id =
            data?.submissionId ??
            data?.id ??
            value.submissionId ??
            value.id ??
            (typeof value.data === 'number' || typeof value.data === 'string'
                ? value.data
                : undefined);
        return typeof id === 'number' || typeof id === 'string'
            ? String(id)
            : undefined;
    };

    const record = (url: string, payload: unknown): void => {
        if (!payload || typeof payload !== 'object') return;
        const value = payload as Record<string, unknown>;
        const parsedUrl = new URL(url, location.href);
        const path = parsedUrl.pathname;
        if (
            /\/api\/service\/judge\/submit\/?$/i.test(path) ||
            /\/(?:nccommon\/)?submit_cd\/?$/i.test(path)
        ) {
            const submissionId = submissionIdFrom(value);
            if (submissionId) state.receipt = { submissionId };
            return;
        }
        if (
            !/\/api\/service\/judge\/submit-status\/?$/i.test(path) &&
            !/\/(?:nccommon\/)?status\/?$/i.test(path)
        )
            return;
        const data =
            value.data && typeof value.data === 'object'
                ? (value.data as Record<string, unknown>)
                : value;
        const submissionId =
            submissionIdFrom(value) ??
            parsedUrl.searchParams.get('submissionId') ??
            state.receipt?.submissionId;
        if (!submissionId) return;
        state.results[submissionId] = {
            status:
                typeof data.status === 'number' ||
                typeof data.status === 'string'
                    ? data.status
                    : undefined,
            verdict:
                typeof data.verdict === 'string' ? data.verdict : undefined,
            desc: typeof data.desc === 'string' ? data.desc : undefined,
            memo: typeof data.memo === 'string' ? data.memo : undefined,
            time:
                typeof data.time === 'number' || typeof data.time === 'string'
                    ? data.time
                    : undefined,
            timeUsed:
                typeof data.timeUsed === 'number' ||
                typeof data.timeUsed === 'string'
                    ? data.timeUsed
                    : undefined,
            memory:
                typeof data.memory === 'number' ||
                typeof data.memory === 'string'
                    ? data.memory
                    : undefined,
            memoryUsed:
                typeof data.memoryUsed === 'number' ||
                typeof data.memoryUsed === 'string'
                    ? data.memoryUsed
                    : undefined,
            judgeReplyDesc:
                typeof data.judgeReplyDesc === 'string'
                    ? data.judgeReplyDesc
                    : undefined,
            timeConsumption:
                typeof data.timeConsumption === 'number' ||
                typeof data.timeConsumption === 'string'
                    ? data.timeConsumption
                    : undefined,
            memoryConsumption:
                typeof data.memoryConsumption === 'number' ||
                typeof data.memoryConsumption === 'string'
                    ? data.memoryConsumption
                    : undefined,
            rightCaseNum:
                typeof data.rightCaseNum === 'number' ||
                typeof data.rightCaseNum === 'string'
                    ? data.rightCaseNum
                    : undefined,
            allCaseNum:
                typeof data.allCaseNum === 'number' ||
                typeof data.allCaseNum === 'string'
                    ? data.allCaseNum
                    : undefined,
            rightHundredRate:
                typeof data.rightHundredRate === 'number' ||
                typeof data.rightHundredRate === 'string'
                    ? data.rightHundredRate
                    : undefined,
        };
    };

    const originalFetch = window.fetch;
    window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const input = args[0];
        const url =
            typeof input === 'string'
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url;
        void response
            .clone()
            .json()
            .then((payload) => record(url, payload))
            .catch(() => undefined);
        return response;
    };

    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (
        method: string,
        url: string | URL,
        ...rest: unknown[]
    ) {
        (
            this as XMLHttpRequest & { __cphNowcoderUrl?: string }
        ).__cphNowcoderUrl = String(url);
        return originalOpen.call(
            this,
            method,
            url,
            rest.length > 0 ? (rest[0] as boolean) : true,
            rest[1] as string | undefined,
            rest[2] as string | undefined,
        );
    };
    XMLHttpRequest.prototype.send = function (
        body?: Document | XMLHttpRequestBodyInit | null,
    ) {
        const url = (this as XMLHttpRequest & { __cphNowcoderUrl?: string })
            .__cphNowcoderUrl;
        if (url) {
            this.addEventListener(
                'load',
                () => {
                    try {
                        record(url, JSON.parse(this.responseText));
                    } catch {
                        // Only structured judge responses are retained.
                    }
                },
                { once: true },
            );
        }
        return originalSend.call(this, body);
    };
}
