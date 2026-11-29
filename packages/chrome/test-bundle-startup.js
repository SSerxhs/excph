const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('node:assert/strict');

const listeners = [];
const bundlePath = path.join(
    __dirname,
    'chrome',
    'unpacked',
    'dist',
    'parserContentScript.js',
);
const source = fs.readFileSync(bundlePath, 'utf8');

vm.runInNewContext(source, {
    URL,
    chrome: {
        runtime: {
            onMessage: {
                addListener(listener) {
                    listeners.push(listener);
                },
            },
        },
    },
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    document: {},
    location: { href: 'https://codeforces.com/contest/1/problem/A' },
});

if (listeners.length !== 1) {
    throw new Error(
        `Parser content bundle registered ${listeners.length} listeners instead of 1`,
    );
}

const injectedListeners = [];
const logs = [];
vm.runInNewContext(
    fs.readFileSync(
        path.join(__dirname, 'chrome', 'unpacked', 'dist', 'injectedScript.js'),
        'utf8',
    ),
    {
        URL,
        chrome: {
            runtime: {
                onMessage: {
                    addListener: (listener) => injectedListeners.push(listener),
                },
            },
        },
        console: { log: (...args) => logs.push(args) },
    },
);
assert.equal(injectedListeners.length, 1);
const message = {
    type: 'excph-log-probe',
    sourceCode: 'raw fixture source',
    stdout: 'raw fixture output',
    failure: new Error('raw fixture error'),
};
const sender = { url: 'https://example.invalid/fixture?token=raw-fixture' };
injectedListeners[0](message, sender);
const rawMessage = logs.find((args) => args[0] === 'Got message');
assert.ok(rawMessage, 'The packaged test build must retain raw Chrome logs.');
assert.equal(rawMessage[1], message);
assert.equal(rawMessage[2], sender);

console.log('Browser bundle startup and raw test-stage logging smoke tests passed.');
