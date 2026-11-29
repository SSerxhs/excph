import test from 'node:test';
import assert from 'node:assert/strict';
import {
    codeforcesContestPageReference,
    codeforcesProblemUrls,
} from '../codeforcesContest';

test('recognizes contest listings without treating problem pages as batches', () => {
    assert.deepEqual(
        codeforcesContestPageReference(
            'https://codeforces.com/contest/2257/problems',
        ),
        { contestId: '2257', kind: 'contest' },
    );
    assert.equal(
        codeforcesContestPageReference(
            'https://codeforces.com/contest/2257/problem/A',
        ),
        null,
    );
});

test('CF PDF attachments can import the contest after problem pages redirect', () => {
    for (const suffix of ['attachments', 'attachments/download/123/statements.pdf']) {
        assert.deepEqual(codeforcesContestPageReference(`https://codeforces.com/gym/104354/${suffix}`),
            { contestId: '104354', kind: 'gym' });
    }
});

test('Codeforces contest list keeps programming problems in API order', () => {
    assert.deepEqual(
        codeforcesProblemUrls(
            {
                status: 'OK',
                result: {
                    problems: [
                        { index: 'A', name: 'Alpha', type: 'PROGRAMMING' },
                        { index: 'B1', name: 'Beta', type: 'PROGRAMMING' },
                        { index: 'C', name: 'Question', type: 'QUESTION' },
                    ],
                },
            },
            { contestId: '2257', kind: 'contest' },
        ),
        [
            {
                index: 'A',
                name: 'Alpha',
                url: 'https://codeforces.com/contest/2257/problem/A',
            },
            {
                index: 'B1',
                name: 'Beta',
                url: 'https://codeforces.com/contest/2257/problem/B1',
            },
        ],
    );
});
