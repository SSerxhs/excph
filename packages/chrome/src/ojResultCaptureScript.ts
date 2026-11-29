export {};

type SafeCapture = {
    receipt?: { submissionId: string };
    results: Record<string, Record<string, unknown>>;
};

type CaptureWindow = Window & {
    __cphOjResultCapture?: SafeCapture;
};

const page = window as CaptureWindow;

if (!page.__cphOjResultCapture) {
    const state: SafeCapture = { results: {} };
    page.__cphOjResultCapture = state;

    const record = (url: string, payload: unknown): void => {
        if (!payload || typeof payload !== 'object') return;
        const data = payload as Record<string, unknown>;

        if (/\/api\/submission\/submit(?:[/?#]|$)/.test(url)) {
            const id = data.submissionId;
            if (typeof id === 'number' || typeof id === 'string') {
                state.receipt = { submissionId: String(id) };
            }
            return;
        }
        if (/\/problem\/submit\//.test(url)) {
            const id = data.runId;
            if (typeof id === 'number' || typeof id === 'string') {
                state.receipt = { submissionId: String(id) };
            }
            return;
        }

        const lojId = new URL(url, location.href).pathname.match(
            /\/api\/submission\/getSubmissionDetail(?:[/?#]|$)/,
        )
            ? String(
                  (data.meta as Record<string, unknown> | undefined)?.id ?? '',
              )
            : '';
        const vjudgeId = new URL(url, location.href).pathname.match(
            /\/solution\/data\/(\d+)/,
        )?.[1];
        const id = lojId || vjudgeId;
        if (!id) return;

        if (vjudgeId) {
            state.results[id] = {
                runId: data.runId,
                processing: data.processing,
                status: data.status,
                statusType: data.statusType,
                runtime: data.runtime,
                memory: data.memory,
            };
        } else {
            const meta = data.meta as Record<string, unknown> | undefined;
            const progress = data.progress as
                Record<string, unknown> | undefined;
            state.results[id] = {
                meta: meta
                    ? {
                          id: meta.id,
                          status: meta.status,
                          score: meta.score,
                          timeUsed: meta.timeUsed,
                          memoryUsed: meta.memoryUsed,
                      }
                    : undefined,
                progress: progress
                    ? { progressType: progress.progressType }
                    : undefined,
            };
        }
        const ids = Object.keys(state.results);
        for (const stale of ids.slice(0, Math.max(0, ids.length - 20))) {
            delete state.results[stale];
        }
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
            this as XMLHttpRequest & { __cphCaptureUrl?: string }
        ).__cphCaptureUrl = String(url);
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
        const url = (this as XMLHttpRequest & { __cphCaptureUrl?: string })
            .__cphCaptureUrl;
        if (url) {
            this.addEventListener(
                'load',
                () => {
                    try {
                        record(url, JSON.parse(this.responseText));
                    } catch {
                        // Only the small structured fields above are retained.
                    }
                },
                { once: true },
            );
        }
        return originalSend.call(this, body);
    };
}
