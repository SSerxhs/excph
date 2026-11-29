export type PtaPollingResult = {
    ok: boolean;
    payload?: unknown;
    status?: number;
    diagnostic?: string;
};

export const readFreshPtaSubmissionResult = async (
    exactSubmissionId: string,
    knownExamId?: string,
    knownApiBase?: string,
): Promise<PtaPollingResult> => {
    const capture = (
        window as typeof window & {
            __cphPtaResultCapture?: {
                submissions: Record<string, unknown>;
            };
        }
    ).__cphPtaResultCapture;
    const captured = capture?.submissions[exactSubmissionId];
    const escapedId = exactSubmissionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exact = new RegExp(
        `/api/exams/[^/]+/submissions/${escapedId}(?:[/?#]|$)`,
    );
    const candidates = performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((name) => exact.test(name));
    const resourceNames = performance
        .getEntriesByType('resource')
        .map((entry) => entry.name);
    const apiContexts: Array<{
        base: string;
        examId: string;
    }> = [];
    if (knownExamId) {
        apiContexts.push({
            base: knownApiBase ?? location.origin,
            examId: knownExamId,
        });
    }
    for (const name of resourceNames) {
        try {
            const absolute = new URL(name).href;
            const api = absolute.match(/^(.*)\/api\/exams\/([^/]+)/);
            if (api) apiContexts.push({ base: api[1], examId: api[2] });
        } catch {
            // Ignore non-URL resource names.
        }
    }
    for (const context of apiContexts.filter(
        (value, index, all) =>
            all.findIndex(
                (candidate) =>
                    candidate.base === value.base &&
                    candidate.examId === value.examId,
            ) === index,
    )) {
        const query = '?customTestDataSubmission=false';
        candidates.push(
            `${context.base}/api/exams/${encodeURIComponent(context.examId)}/submissions/${encodeURIComponent(exactSubmissionId)}${query}`,
            `${context.base}/api/submissions/${encodeURIComponent(exactSubmissionId)}${query}`,
        );
    }
    const problemSetId = location.pathname.match(
        /^\/problem-sets\/([^/]+)\/exam\/submissions\//,
    )?.[1];
    if (problemSetId) {
        candidates.push(
            `${location.origin}/api/exams/${encodeURIComponent(problemSetId)}/submissions/${encodeURIComponent(exactSubmissionId)}`,
        );
    }
    let lastStatus: number | undefined;
    for (const url of [...new Set(candidates)]) {
        try {
            const requestUrl = new URL(url, location.href);
            requestUrl.searchParams.set('_cph', String(Date.now()));
            const response = await fetch(requestUrl.href, {
                credentials: 'include',
                cache: 'no-store',
                headers: {
                    'Cache-Control': 'no-cache',
                    Pragma: 'no-cache',
                },
            });
            lastStatus = response.status;
            if (response.status === 429) {
                return {
                    ok: false,
                    status: 429,
                    diagnostic: `pta_api:rate_limited:${requestUrl.pathname}`,
                };
            }
            if (!response.ok) continue;
            return {
                ok: true,
                payload: await response.json(),
                diagnostic: `pta_api:ok:${response.status}:${requestUrl.pathname}`,
            };
        } catch {
            // Try the next address derived from this exact detail page.
        }
    }
    if (captured) {
        return {
            ok: true,
            payload: captured,
            status: lastStatus,
            diagnostic: `pta_api:captured_page_fallback:candidates=${new Set(candidates).size}:status=${lastStatus ?? 0}`,
        };
    }
    if (capture) {
        return {
            ok: false,
            status: lastStatus ?? 0,
            diagnostic: `pta_api:waiting_for_fresh_response:candidates=${new Set(candidates).size}:status=${lastStatus ?? 0}`,
        };
    }
    return {
        ok: false,
        status: lastStatus,
        diagnostic: `pta_api:no_result:candidates=${new Set(candidates).size}:status=${lastStatus ?? 0}:exam=${knownExamId ?? 'none'}:base=${knownApiBase ?? 'none'}:path=${location.pathname}`,
    };
};
