import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const loadLogger = (testStage: boolean, production: boolean, debug = false) => {
    const calls: unknown[][] = [];
    const exports: { default?: (...args: unknown[]) => void } = {};
    runInNewContext(readFileSync(require.resolve('../log'), 'utf8'), {
        exports,
        require: (id: string) => {
            if (id === './releaseStage') return { IS_TEST_STAGE: testStage };
            if (id === './config') return { default: { debug }, __esModule: true };
            throw new Error(`Unexpected module: ${id}`);
        },
        process: { env: { NODE_ENV: production ? 'production' : 'development' } },
        console: { log: (...args: unknown[]) => calls.push(args) },
    });
    return { log: exports.default!, calls };
};

test('the test stage keeps original messages, objects and errors in production builds', () => {
    const { log, calls } = loadLogger(true, true);
    const message = 'raw fixture path /Users/fixture/main.cpp';
    const failure = new Error('raw fixture error');
    const payload: Record<string, unknown> = {
        sourceCode: 'raw fixture source',
        stdout: 'raw fixture output',
        token: 'raw fixture token',
    };
    payload.circular = payload;
    log(message, payload, failure);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], message);
    assert.equal(calls[0][1], payload);
    assert.equal(calls[0][2], failure);
});

test('outside the test stage production builds keep debug logging disabled', () => {
    const { log, calls } = loadLogger(false, true, true);
    log('fixture');
    assert.equal(calls.length, 0);
});

test('outside the test stage development logging still follows its debug flag', () => {
    const enabled = loadLogger(false, false, true);
    enabled.log('fixture');
    assert.deepEqual(enabled.calls, [['fixture']]);
    const disabled = loadLogger(false, false);
    disabled.log('fixture');
    assert.equal(disabled.calls.length, 0);
});
