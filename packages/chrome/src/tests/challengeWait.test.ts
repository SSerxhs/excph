import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForPageChallenge } from '../challengeWait';

test('an automatically cleared challenge does not request manual action', async () => {
    let now = 0;
    let prompted = 0;
    const action = await waitForPageChallenge({
        now: () => now,
        readAction: () => (now < 500 ? 'Cloudflare' : null),
        wait: async (ms) => {
            now += ms;
        },
        manual: {
            deadline: 5_000,
            onRequired: async () => {
                prompted += 1;
            },
        },
    });
    assert.equal(action, null);
    assert.equal(prompted, 0);
});

test('a persistent challenge prompts once and resumes only after it clears', async () => {
    let now = 0;
    let prompted = 0;
    const action = await waitForPageChallenge({
        now: () => now,
        automaticWaitMs: 1_000,
        readAction: () => (now < 2_000 ? 'Cloudflare' : null),
        wait: async (ms) => {
            now += ms;
        },
        manual: {
            deadline: 5_000,
            onRequired: async (message) => {
                assert.equal(now, 1_000);
                assert.equal(message, 'Cloudflare');
                prompted += 1;
            },
        },
    });
    assert.equal(action, null);
    assert.equal(now, 2_000);
    assert.equal(prompted, 1);
});

test('background timer throttling does not turn a wall-clock grace period into 60 ticks', async () => {
    let now = 0;
    let polls = 0;
    const action = await waitForPageChallenge({
        now: () => now,
        readAction: () => 'Cloudflare',
        wait: async () => {
            polls += 1;
            now += 10_000;
        },
    });
    assert.equal(action, 'Cloudflare');
    assert.equal(polls, 3);
});

test('an expired challenge cannot authorize a late submission', async () => {
    let now = 0;
    let prompted = 0;
    const action = await waitForPageChallenge({
        now: () => now,
        readAction: () => (now === 0 ? 'Cloudflare' : null),
        wait: async () => {
            now = 2_000;
        },
        manual: {
            deadline: 1_000,
            onRequired: async () => {
                prompted += 1;
            },
        },
    });
    assert.equal(action, 'Cloudflare');
    assert.equal(prompted, 0);
});

test('manual verification remains blocked at its deadline', async () => {
    let now = 0;
    let prompted = 0;
    const action = await waitForPageChallenge({
        now: () => now,
        automaticWaitMs: 0,
        readAction: () => 'Cloudflare',
        wait: async (ms) => {
            now += ms;
        },
        manual: {
            deadline: 1_000,
            onRequired: async () => {
                prompted += 1;
            },
        },
    });
    assert.equal(action, 'Cloudflare');
    assert.equal(now, 1_000);
    assert.equal(prompted, 1);
});
