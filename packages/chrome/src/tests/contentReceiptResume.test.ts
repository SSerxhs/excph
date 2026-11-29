import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import {
    isFreshSubmissionRequest,
    UNATTEMPTED_SUBMISSION_WINDOW_MS,
} from '@cph/protocol';
import { trackReceipt } from '../receiptTracking';

test('a reloaded content script tracks the saved receipt without recovering or submitting source', async () => {
    const compiled = readFileSync(
        require.resolve('../multiOjContentScript'),
        'utf8',
    );
    let listener: (message: unknown) => void = () => {
        throw new Error('listener missing');
    };
    let observed = 0;
    let terminal!: () => void;
    const finished = new Promise<void>((resolve) => {
        terminal = resolve;
    });
    const adapter = {
        id: 'hdu',
        matches: () => true,
        findReceipt: () => {
            throw new Error('must not rediscover a saved receipt');
        },
        recoverReceipt: () => {
            throw new Error('must not recover using cleared source');
        },
        submit: () => {
            throw new Error('must not resubmit');
        },
        observe: async function* () {
            observed += 1;
            yield {
                protocolVersion: 1,
                jobId: 'saved-job',
                state: 'accepted',
                submissionId: '99',
                verdict: 'Accepted',
            };
        },
    };
    const modules: Record<string, unknown> = {
        '@cph/protocol': {
            isFreshSubmissionRequest,
            UNATTEMPTED_SUBMISSION_WINDOW_MS,
        },
        './oj/dom': {},
        './oj': { getAdapter: () => adapter },
        './receiptTracking': { trackReceipt },
        './challengeWait': {
            waitForPageChallenge: () => {
                throw new Error(
                    'must not gate tracking of a confirmed receipt',
                );
            },
        },
    };
    runInNewContext(compiled, {
        exports: {},
        require: (id: string) => {
            assert.ok(id in modules, id);
            return modules[id];
        },
        URL,
        document: { readyState: 'complete', title: 'HDU result' },
        location: new URL(
            'https://acm.hdu.edu.cn/status.php?pid=1000&first=100',
        ),
        chrome: {
            runtime: {
                onMessage: {
                    addListener: (handler: typeof listener) => {
                        listener = handler;
                    },
                },
                sendMessage: async (message: {
                    event?: { state?: string };
                }) => {
                    if (message.event?.state === 'accepted') terminal();
                    return {};
                },
            },
        },
    });
    const message = {
        type: 'cph-submit-job',
        request: { jobId: 'saved-job', oj: 'hdu', sourceCode: '' },
        receipt: {
            jobId: 'saved-job',
            submissionId: '99',
            detailUrl: 'https://acm.hdu.edu.cn/status.php?pid=1000&first=100',
        },
    };
    listener(message);
    listener(message);
    await finished;
    assert.equal(observed, 1);
});
