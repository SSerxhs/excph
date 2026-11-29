import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleLineGroups, sampleGroupsForText } from '../index';

test('sample groups require unchanged text and a valid ID for every line', () => {
    const input = { text: '2\n5\n8', groups: [0, 1, 2] };
    assert.deepEqual(sampleLineGroups(input, '2\r\n5\r\n8'), input);
    assert.equal(sampleLineGroups(input, '2\n6\n8'), undefined);
    assert.equal(sampleLineGroups({ ...input, groups: [0, 1] }, input.text), undefined);
    for (const group of [-1, 0.5, NaN, Infinity, 100001, '1']) {
        assert.equal(sampleLineGroups({ ...input, groups: [0, group, 2] }, input.text), undefined);
    }
    assert.equal(sampleLineGroups({ text: 'x'.repeat(65537), groups: [1] }, 'x'.repeat(65537)), undefined);
});

test('stale input groups do not remove valid output groups', () => {
    assert.deepEqual(sampleGroupsForText({
        input: { text: 'old', groups: [1] },
        output: { text: 'answer', groups: [1] },
    }, 'edited', 'answer'), { output: { text: 'answer', groups: [1] } });
    assert.equal(sampleGroupsForText({ input: { text: 'old', groups: [1] } }, 'edited', ''), undefined);
});
