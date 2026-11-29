import assert from 'node:assert/strict';
import test from 'node:test';
import {
    MAX_STALLED_SUBMISSION_REFRESHES,
    STALLED_SUBMISSION_REFRESH_MS,
    SUBMISSION_REFRESH_CHECK_INTERVAL_MS,
    refreshStalledSubmission,
    stalledSubmissionRefreshPlan,
    type SubmissionRefreshJob,
    type SubmissionRefreshRuntime,
} from '../submissionRefresh';

const started = Date.parse('2026-09-06T00:00:00Z');
const job = (
    oj: 'codeforces' | 'pta' | 'hdu' = 'codeforces',
): SubmissionRefreshJob => {
    const sites = {
        codeforces: {
            problem: {
                url: 'https://codeforces.com/contest/4/problem/A',
                id: '4A',
                contestId: '4',
            },
            detailUrl: 'https://codeforces.com/contest/4/submission/99',
        },
        pta: {
            problem: {
                url: 'https://pintia.cn/problem-sets/4/exam/problems/1',
                id: '1',
                contestId: '4',
            },
            detailUrl: 'https://pintia.cn/problem-sets/4/exam/submissions/99',
        },
        hdu: {
            problem: {
                url: 'https://acm.hdu.edu.cn/showproblem.php?pid=1000',
                id: '1000',
                contestId: undefined,
            },
            detailUrl: 'https://acm.hdu.edu.cn/status.php?pid=1000&first=100',
        },
    };
    return {
        request: {
            jobId: 'job',
            oj,
            problem: sites[oj].problem,
            createdAt: new Date(started).toISOString(),
        },
        tabId: 10,
        events: [
            {
                protocolVersion: 1,
                jobId: 'job',
                sequence: 1,
                state: 'judging',
                submissionId: '99',
                detailUrl: sites[oj].detailUrl,
                verdict: 'TESTING',
                testNumber: 1,
                timestamp: new Date(started).toISOString(),
            },
        ],
    };
};

test('stalled result refresh requires a confirmed matching receipt and an active job', () => {
    assert.equal(STALLED_SUBMISSION_REFRESH_MS, 2_000);
    assert.equal(SUBMISSION_REFRESH_CHECK_INTERVAL_MS, 1_000);
    for (const oj of ['codeforces', 'pta', 'hdu'] as const) {
        const active = job(oj);
        assert.equal(
            stalledSubmissionRefreshPlan(active, started + 1_999),
            undefined,
        );
        assert.equal(
            stalledSubmissionRefreshPlan(
                active,
                started + STALLED_SUBMISSION_REFRESH_MS,
            )?.receipt.submissionId,
            '99',
        );
        assert.equal(
            stalledSubmissionRefreshPlan(active, started + 30 * 60_000),
            undefined,
        );
        for (const state of [
            'queued',
            'dispatched',
            'needs_user_action',
            'accepted',
            'rejected',
            'failed',
            'cancelled',
            'expired',
        ] as const) {
            assert.equal(
                stalledSubmissionRefreshPlan(
                    { ...active, events: [{ ...active.events[0], state }] },
                    started + 20_000,
                ),
                undefined,
            );
        }
        assert.equal(
            stalledSubmissionRefreshPlan(
                { ...active, terminal: true },
                started + 20_000,
            ),
            undefined,
        );
        assert.equal(
            stalledSubmissionRefreshPlan(
                { ...active, tabId: undefined },
                started + 20_000,
            ),
            undefined,
        );
        for (const detailUrl of [
            undefined,
            'https://example.org/submission/99',
            active.request.problem.url,
        ]) {
            assert.equal(
                stalledSubmissionRefreshPlan(
                    {
                        ...active,
                        events: [{ ...active.events[0], detailUrl }],
                    },
                    started + 20_000,
                ),
                undefined,
            );
        }
        assert.equal(
            stalledSubmissionRefreshPlan(
                {
                    ...active,
                    events: [{ ...active.events[0], submissionId: undefined }],
                },
                started + 20_000,
            ),
            undefined,
        );
    }
});

test('identical polling events do not hide a stall but real progress postpones refresh', () => {
    const active = job();
    active.events.push({
        ...active.events[0],
        sequence: 2,
        timestamp: new Date(started + 19_000).toISOString(),
    });
    assert.ok(stalledSubmissionRefreshPlan(active, started + 20_000));
    active.events[1].testNumber = 2;
    assert.equal(
        stalledSubmissionRefreshPlan(active, started + 20_000),
        undefined,
    );
});

test('refresh attempts have a cooldown and a persisted per-job limit', () => {
    const active = job();
    active.resultRefresh = { at: started + 20_000, count: 1 };
    assert.equal(
        stalledSubmissionRefreshPlan(active, started + 21_999),
        undefined,
    );
    assert.equal(
        stalledSubmissionRefreshPlan(active, started + 22_000)?.attempt.count,
        2,
    );
    active.resultRefresh.count = MAX_STALLED_SUBMISSION_REFRESHES;
    assert.equal(
        stalledSubmissionRefreshPlan(active, started + 90_000),
        undefined,
    );
});

const harness = (initial: SubmissionRefreshJob) => {
    let current: SubmissionRefreshJob | undefined = initial;
    const calls: unknown[] = [];
    let tab = {
        id: 10,
        url: initial.events[0].detailUrl!,
        status: 'complete',
        pendingUrl: '',
    };
    const runtime: SubmissionRefreshRuntime = {
        now: () => started + 20_000,
        getJob: async () => current,
        getTab: async () => tab,
        reserve: async (_id, plan) => {
            const eligible = stalledSubmissionRefreshPlan(
                current,
                runtime.now(),
            );
            if (!eligible || eligible.sequence !== plan.sequence) return false;
            current!.resultRefresh = plan.attempt;
            return true;
        },
        reload: async (id, options) => {
            calls.push({ reload: id, options });
        },
        navigate: async (id, options) => {
            calls.push({ navigate: id, options });
        },
        diagnostic: async (_id, stage, detail) => {
            calls.push({ stage, detail });
        },
    };
    return {
        runtime,
        calls,
        setJob: (value?: SubmissionRefreshJob) => {
            current = value;
        },
        setTab: (value: typeof tab) => {
            tab = value;
        },
    };
};

test('refreshes only the existing result tab, bypasses cache and never changes focus', async () => {
    for (const oj of ['codeforces', 'pta', 'hdu'] as const) {
        const active = job(oj);
        const { runtime, calls } = harness(active);
        await refreshStalledSubmission('job', runtime);
        assert.deepEqual(calls[0], {
            reload: 10,
            options: { bypassCache: true },
        });
        assert.equal(calls.length, 2);
        await refreshStalledSubmission('job', runtime);
        assert.equal(calls.length, 2);
    }
});

test('a confirmed CF status landing navigates to the exact saved result using GET', async () => {
    const active = job();
    const h = harness(active);
    h.setTab({
        id: 10,
        url: 'https://codeforces.com/contest/4/my',
        status: 'complete',
        pendingUrl: '',
    });
    await refreshStalledSubmission('job', h.runtime);
    assert.deepEqual(h.calls[0], {
        navigate: 10,
        options: { url: active.events[0].detailUrl },
    });
});

test('does not refresh submit pages, loading pages, manual navigation or finished jobs', async () => {
    for (const url of [
        'https://codeforces.com/contest/4/submit',
        'https://codeforces.com/enter',
        'https://codeforces.com/contest/4/submission/100',
        'https://example.org/',
    ]) {
        const h = harness(job());
        h.setTab({ id: 10, url, status: 'complete', pendingUrl: '' });
        await refreshStalledSubmission('job', h.runtime);
        assert.deepEqual(h.calls, []);
    }
    const active = job();
    for (const status of ['loading', 'complete']) {
        const h = harness(active);
        h.setTab({
            id: 10,
            url: active.events[0].detailUrl!,
            status,
            pendingUrl: 'https://codeforces.com/enter',
        });
        await refreshStalledSubmission('job', h.runtime);
        assert.deepEqual(h.calls, []);
    }
    for (const terminal of [undefined, { ...active, terminal: true }]) {
        const h = harness(active);
        h.runtime.getTab = async () => {
            h.setJob(terminal);
            return {
                id: 10,
                url: active.events[0].detailUrl,
                status: 'complete',
            };
        };
        await refreshStalledSubmission('job', h.runtime);
        assert.deepEqual(h.calls, []);
    }
});

test('refresh API failures are diagnosed and consume an attempt rather than loop', async () => {
    const h = harness(job());
    h.runtime.reload = async () => {
        throw new Error('tab closed');
    };
    await refreshStalledSubmission('job', h.runtime);
    assert.deepEqual(h.calls[0], {
        stage: 'stalled_result_page_refresh_failed',
        detail: 'tab closed',
    });
    await refreshStalledSubmission('job', h.runtime);
    assert.equal(h.calls.length, 1);
});
