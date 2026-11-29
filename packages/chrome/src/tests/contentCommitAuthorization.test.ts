import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
    isFreshSubmissionRequest,
    UNATTEMPTED_SUBMISSION_WINDOW_MS,
} from '@cph/protocol';

test('owner loss during adapter preparation prevents the final submit action', async () => {
    const compiled = readFileSync(
        require.resolve('../multiOjContentScript'),
        'utf8',
    );
    let listener!: (message: unknown) => void;
    let authorizeCalls = 0;
    let submits = 0;
    let done!: () => void;
    const finished = new Promise<void>((resolve) => {
        done = resolve;
    });
    const events: Array<{ state: string; error?: { code: string } }> = [];
    const modules: Record<string, unknown> = {
        '@cph/protocol': {
            isFreshSubmissionRequest,
            UNATTEMPTED_SUBMISSION_WINDOW_MS,
        },
        './oj/dom': {
            pageExplicitUserAction: () => null,
            pageNeedsUserAction: () => null,
            pageSubmissionFailure: () => null,
        },
        './oj': {
            getAdapter: () => ({
                id: 'codeforces',
                matches: () => true,
                findReceipt: () => null,
                submit: async (
                    _request: unknown,
                    context: { assertCanCommit(): Promise<void> },
                ) => {
                    await context.assertCanCommit();
                    submits += 1;
                    return null;
                },
            }),
        },
        './receiptTracking': {},
        './challengeWait': {},
    };
    runInNewContext(compiled, {
        exports: {},
        URL,
        require: (id: string) => {
            assert.ok(id in modules, id);
            return modules[id];
        },
        document: {
            readyState: 'complete',
            title: 'Codeforces',
            forms: [],
            querySelector: () => null,
            querySelectorAll: () => [],
        },
        location: new URL('https://codeforces.com/contest/1/submit'),
        chrome: {
            runtime: {
                onMessage: {
                    addListener: (handler: typeof listener) => {
                        listener = handler;
                    },
                },
                sendMessage: async (message: {
                    type: string;
                    event?: { state: string; error?: { code: string } };
                }) => {
                    if (message.type === 'cph-submit-attempting') {
                        return {
                            ok: true,
                            attemptedAt: new Date().toISOString(),
                        };
                    }
                    if (message.type === 'cph-submit-authorize') {
                        authorizeCalls += 1;
                        return { ok: authorizeCalls === 1 };
                    }
                    if (message.event) {
                        events.push(message.event);
                        if (message.event.state === 'failed') done();
                    }
                    return {};
                },
            },
        },
    });
    listener({
        type: 'cph-submit-job',
        request: {
            jobId: 'owner-loss',
            oj: 'codeforces',
            createdAt: new Date().toISOString(),
        },
    });
    await finished;
    assert.equal(authorizeCalls, 2);
    assert.equal(submits, 0);
    assert.deepEqual(
        events.map((event) => event.state),
        ['failed'],
    );
    assert.equal(events[0].error?.code, 'job_cancelled');
});

test('a challenge appearing during preparation prevents the final submit action', async () => {
    const compiled = readFileSync(
        require.resolve('../multiOjContentScript'),
        'utf8',
    );
    let listener!: (message: unknown) => void;
    let challenge = false;
    let submits = 0;
    let done!: () => void;
    const finished = new Promise<void>((resolve) => {
        done = resolve;
    });
    const events: Array<{ state: string; error?: { code: string } }> = [];
    const modules: Record<string, unknown> = {
        '@cph/protocol': {
            isFreshSubmissionRequest,
            UNATTEMPTED_SUBMISSION_WINDOW_MS,
        },
        './oj/dom': {
            pageExplicitUserAction: () => null,
            pageNeedsUserAction: () =>
                challenge ? 'Cloudflare verification required.' : null,
            pageSubmissionFailure: () => null,
        },
        './oj': {
            getAdapter: () => ({
                id: 'codeforces',
                matches: () => true,
                findReceipt: () => null,
                submit: async (
                    _request: unknown,
                    context: { assertCanCommit(): Promise<void> },
                ) => {
                    challenge = true;
                    await context.assertCanCommit();
                    submits += 1;
                    return null;
                },
            }),
        },
        './receiptTracking': {},
        './challengeWait': {
            waitForPageChallenge: async () =>
                'Cloudflare verification required.',
        },
    };
    runInNewContext(compiled, {
        exports: {},
        URL,
        require: (id: string) => {
            assert.ok(id in modules, id);
            return modules[id];
        },
        document: {
            readyState: 'complete',
            title: 'Codeforces',
            forms: [],
            querySelector: () => null,
            querySelectorAll: () => [],
        },
        location: new URL('https://codeforces.com/contest/1/submit'),
        chrome: {
            runtime: {
                onMessage: {
                    addListener: (handler: typeof listener) => {
                        listener = handler;
                    },
                },
                sendMessage: async (message: {
                    type: string;
                    event?: { state: string; error?: { code: string } };
                }) => {
                    if (message.type === 'cph-submit-attempting') {
                        return {
                            ok: true,
                            attemptedAt: new Date().toISOString(),
                        };
                    }
                    if (message.type === 'cph-submit-authorize') {
                        return { ok: true };
                    }
                    if (message.event) {
                        events.push(message.event);
                        if (message.event.state === 'needs_user_action') done();
                    }
                    return {};
                },
            },
        },
    });
    listener({
        type: 'cph-submit-job',
        request: {
            jobId: 'late-challenge',
            oj: 'codeforces',
            createdAt: new Date().toISOString(),
        },
    });
    await finished;
    assert.equal(submits, 0);
    assert.deepEqual(
        events.map((event) => event.state),
        ['needs_user_action'],
    );
    assert.equal(events[0].error?.code, 'user_action_required');
});
