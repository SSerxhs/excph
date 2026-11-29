import assert from 'assert/strict';
import test from 'node:test';
import {
    AUTOMATIC_SUBMISSION_TAB_ACTIVE,
    createSubmissionTab,
    type SubmissionTabBrowser,
} from '../submissionTab';

test('automatic submission tabs always start in the background', () => {
    assert.equal(AUTOMATIC_SUBMISSION_TAB_ACTIVE, false);
});

test('submission tab uses an existing normal browser window', async () => {
    const calls: unknown[] = [];
    const browser: SubmissionTabBrowser = {
        async getNormalWindows() {
            return [
                { id: 4, focused: false },
                { id: 7, focused: true },
            ];
        },
        async createTab(options) {
            calls.push(options);
            return { id: 9, status: 'loading' };
        },
        async createWindow() {
            throw new Error('unexpected window creation');
        },
        async queryTabs() {
            return [];
        },
    };

    const tab = await createSubmissionTab(
        browser,
        'https://atcoder.jp/contests/abc086/submit',
        false,
    );
    assert.equal(tab.id, 9);
    assert.deepEqual(calls, [
        {
            active: false,
            url: 'https://atcoder.jp/contests/abc086/submit',
            windowId: 7,
        },
    ]);
});

test('submission creates a normal window when none exists', async () => {
    const calls: unknown[] = [];
    const browser: SubmissionTabBrowser = {
        async getNormalWindows() {
            return [];
        },
        async createTab() {
            throw new Error('unexpected tab creation');
        },
        async createWindow(options) {
            calls.push(options);
            return { id: 12, tabs: [{ id: 13, status: 'loading' }] };
        },
        async queryTabs() {
            return [];
        },
    };

    const tab = await createSubmissionTab(
        browser,
        'https://atcoder.jp/contests/abc086/submit',
        false,
    );
    assert.equal(tab.id, 13);
    assert.deepEqual(calls, [
        {
            focused: true,
            type: 'normal',
            url: 'https://atcoder.jp/contests/abc086/submit',
        },
    ]);
});

test('submission waits for a newly created window to expose its tab', async () => {
    let queryAttempts = 0;
    const browser: SubmissionTabBrowser = {
        async getNormalWindows() {
            return [];
        },
        async createTab() {
            throw new Error('unexpected tab creation');
        },
        async createWindow() {
            return { id: 12 };
        },
        async queryTabs() {
            queryAttempts += 1;
            if (queryAttempts === 1) throw new Error('No current window');
            return [{ id: 13, status: 'loading' }];
        },
    };

    const tab = await createSubmissionTab(
        browser,
        'https://judge.yosupo.jp/problem/aplusb',
        false,
    );
    assert.equal(tab.id, 13);
    assert.equal(queryAttempts, 2);
});

test('submission replaces a stale normal window', async () => {
    let created = false;
    const browser: SubmissionTabBrowser = {
        async getNormalWindows() {
            return [{ id: 7, focused: true }];
        },
        async createTab() {
            throw new Error('No current window');
        },
        async createWindow() {
            created = true;
            return { id: 12, tabs: [{ id: 13, status: 'loading' }] };
        },
        async queryTabs() {
            return [];
        },
    };

    const tab = await createSubmissionTab(
        browser,
        'https://judge.yosupo.jp/problem/aplusb',
        false,
    );
    assert.equal(tab.id, 13);
    assert.equal(created, true);
});

test('submission window errors identify the browser API stage', async () => {
    const browser: SubmissionTabBrowser = {
        async getNormalWindows() {
            return [];
        },
        async createTab() {
            throw new Error('unexpected tab creation');
        },
        async createWindow() {
            throw new Error('No current window');
        },
        async queryTabs() {
            return [];
        },
    };

    await assert.rejects(
        createSubmissionTab(browser, 'https://qoj.ac/problem/18888', false),
        /window_create_failed: No current window/,
    );
});
