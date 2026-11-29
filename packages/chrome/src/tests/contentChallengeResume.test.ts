import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
    isFreshSubmissionRequest,
    UNATTEMPTED_SUBMISSION_WINDOW_MS,
} from '@cph/protocol';
import { waitForPageChallenge } from '../challengeWait';
import { trackReceipt } from '../receiptTracking';

const runChallenge = async (clearAfterMs: number | null) => {
    const compiled = readFileSync(
        require.resolve('../multiOjContentScript'),
        'utf8',
    );
    let challenge = true;
    let elapsed = 0;
    let attempted = 0;
    let submitted = 0;
    let listener!: (message: unknown) => void;
    let ready!: () => void;
    const finished = new Promise<void>((resolve) => {
        ready = resolve;
    });
    const events: string[] = [];
    const diagnostics: string[] = [];
    const receipt = {
        jobId: 'challenge-job',
        submissionId: '77',
        detailUrl: 'https://atcoder.jp/contests/abc086/submissions/77',
    };
    const modules: Record<string, unknown> = {
        '@cph/protocol': {
            isFreshSubmissionRequest,
            UNATTEMPTED_SUBMISSION_WINDOW_MS,
        },
        './oj/dom': {
            wait: async (milliseconds: number) => {
                elapsed += milliseconds;
                if (clearAfterMs !== null && elapsed >= clearAfterMs)
                    challenge = false;
            },
            pageExplicitUserAction: () =>
                challenge ? 'Cloudflare verification required.' : null,
            pageNeedsUserAction: () =>
                challenge ? 'Cloudflare verification required.' : null,
            pageSubmissionFailure: () => null,
        },
        './challengeWait': {
            waitForPageChallenge: (
                options: Parameters<typeof waitForPageChallenge>[0],
            ) =>
                waitForPageChallenge({
                    ...options,
                    now: () => elapsed,
                    automaticWaitMs: 1_000,
                }),
        },
        './receiptTracking': { trackReceipt },
        './oj': {
            getAdapter: () => ({
                id: 'atcoder',
                matches: () => true,
                findReceipt: () => null,
                submit: async (request: { sourceCode: string }) => {
                    assert.equal(challenge, false);
                    assert.equal(request.sourceCode, 'original snapshot');
                    submitted += 1;
                    return receipt;
                },
                observe: async function* () {
                    yield {
                        protocolVersion: 1,
                        jobId: receipt.jobId,
                        state: 'accepted',
                        verdict: 'AC',
                        submissionId: receipt.submissionId,
                    };
                },
            }),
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
            title: 'AtCoder',
            forms: [{}],
            querySelector: () => (challenge ? {} : null),
            querySelectorAll: (selector: string) =>
                selector.includes('input[name=')
                    ? [{ value: challenge ? '' : 'private-verification-value' }]
                    : [{}],
        },
        location: new URL('https://atcoder.jp/contests/abc086/submit'),
        chrome: {
            runtime: {
                onMessage: {
                    addListener: (handler: typeof listener) => {
                        listener = handler;
                    },
                },
                sendMessage: async (message: {
                    type: string;
                    stage?: string;
                    detail?: string;
                    event?: { state: string };
                }) => {
                    if (message.type === 'cph-submit-diagnostic')
                        diagnostics.push(`${message.stage}:${message.detail}`);
                    if (message.event) {
                        events.push(message.event.state);
                        if (
                            message.event.state === 'needs_user_action' ||
                            message.event.state === 'accepted'
                        )
                            ready();
                    }
                    if (message.type === 'cph-submit-attempting') {
                        attempted += 1;
                        return {
                            ok: true,
                            attemptedAt: new Date().toISOString(),
                        };
                    }
                    return { ok: true };
                },
            },
        },
    });
    listener({
        type: 'cph-submit-job',
        request: {
            jobId: receipt.jobId,
            oj: 'atcoder',
            sourceCode: 'original snapshot',
            createdAt: new Date().toISOString(),
        },
    });
    await finished;
    return {
        attempted,
        submitted,
        events,
        diagnostics,
        clear: () => {
            challenge = false;
        },
    };
};

test('verification clearing during the original window continues without another command', async () => {
    const result = await runChallenge(500);
    assert.equal(result.attempted, 1);
    assert.equal(result.submitted, 1);
    assert.deepEqual(result.events, ['submitted', 'accepted']);
    assert.ok(
        result.diagnostics.some((value) =>
            value.startsWith('challenge_wait_started:'),
        ),
    );
    assert.ok(
        result.diagnostics.every(
            (value) => !value.includes('private-verification-value'),
        ),
    );
});

test('verification clearing after the bounded wait cannot submit the old job', async () => {
    const result = await runChallenge(null);
    assert.equal(result.attempted, 0);
    assert.equal(result.submitted, 0);
    result.clear();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(result.submitted, 0);
    assert.deepEqual(result.events, ['needs_user_action']);
});
