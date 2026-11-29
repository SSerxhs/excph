type SafeTestcase = {
    result?: unknown;
    time?: unknown;
    memory?: unknown;
    score?: unknown;
    testcaseScore?: unknown;
};

type CaptureState = {
    submissions: Record<string, unknown>;
};

type CaptureWindow = Window & {
    __cphPtaResultCapture?: CaptureState;
};

const page = window as CaptureWindow;

if (!page.__cphPtaResultCapture) {
    const state: CaptureState = { submissions: {} };
    page.__cphPtaResultCapture = state;

    const submissionIdFromUrl = (value: string): string | undefined =>
        new URL(value, location.href).pathname.match(
            /\/api\/(?:exams\/[^/]+\/)?submissions\/([A-Za-z0-9_-]+)(?:\/|$)/,
        )?.[1];

    const safePayload = (payload: unknown): unknown => {
        if (!payload || typeof payload !== 'object') return undefined;
        const envelope = payload as Record<string, unknown>;
        const data =
            envelope.data && typeof envelope.data === 'object'
                ? (envelope.data as Record<string, unknown>)
                : envelope;
        const rawSubmission =
            data.submission && typeof data.submission === 'object'
                ? (data.submission as Record<string, unknown>)
                : data;
        const rawContents = Array.isArray(rawSubmission.judgeResponseContents)
            ? (rawSubmission.judgeResponseContents as Array<
                  Record<string, unknown>
              >)
            : [];
        const programming = rawContents[0]?.programmingJudgeResponseContent as
            Record<string, unknown> | undefined;
        const rawTestcases =
            programming?.testcaseJudgeResults &&
            typeof programming.testcaseJudgeResults === 'object'
                ? (programming.testcaseJudgeResults as Record<
                      string,
                      Record<string, unknown>
                  >)
                : undefined;
        const testcaseJudgeResults = rawTestcases
            ? Object.fromEntries(
                  Object.entries(rawTestcases).map(([key, testcase]) => [
                      key,
                      {
                          result: testcase.result,
                          time: testcase.time,
                          memory: testcase.memory,
                          score: testcase.score,
                          testcaseScore: testcase.testcaseScore,
                      } satisfies SafeTestcase,
                  ]),
              )
            : undefined;
        return {
            submission: {
                id: rawSubmission.id,
                status: rawSubmission.status,
                score: rawSubmission.score,
                time: rawSubmission.time,
                memory: rawSubmission.memory,
                judgeResponseContents: testcaseJudgeResults
                    ? [
                          {
                              programmingJudgeResponseContent: {
                                  testcaseJudgeResults,
                              },
                          },
                      ]
                    : undefined,
            },
            queued: data.queued,
        };
    };

    const accept = (url: string, payload: unknown): void => {
        const submissionId = submissionIdFromUrl(url);
        const safe = safePayload(payload);
        if (!submissionId || !safe) return;
        state.submissions[submissionId] = safe;
        const ids = Object.keys(state.submissions);
        for (const stale of ids.slice(0, Math.max(0, ids.length - 20))) {
            delete state.submissions[stale];
        }
    };

    const originalFetch = window.fetch;
    window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        const request = args[0];
        const url =
            typeof request === 'string'
                ? request
                : request instanceof URL
                  ? request.href
                  : request.url;
        const method = (
            args[1]?.method ??
            (request instanceof Request ? request.method : 'GET')
        ).toUpperCase();
        if (method === 'GET' && submissionIdFromUrl(url)) {
            void response
                .clone()
                .json()
                .then((payload) => accept(url, payload))
                .catch(() => undefined);
        }
        return response;
    };

    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (
        method: string,
        url: string | URL,
        ...rest: unknown[]
    ) {
        const request = this as XMLHttpRequest & {
            __cphPtaResultUrl?: string;
        };
        const value = String(url);
        request.__cphPtaResultUrl =
            method.toUpperCase() === 'GET' && submissionIdFromUrl(value)
                ? value
                : undefined;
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
        const request = this as XMLHttpRequest & {
            __cphPtaResultUrl?: string;
        };
        const url = request.__cphPtaResultUrl;
        if (url) {
            this.addEventListener(
                'load',
                () => {
                    try {
                        accept(url, JSON.parse(this.responseText));
                    } catch {
                        // Only structured JSON result responses are retained.
                    }
                },
                { once: true },
            );
        }
        return originalSend.call(this, body);
    };
}
