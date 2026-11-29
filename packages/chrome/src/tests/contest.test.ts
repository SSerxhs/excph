import assert from 'node:assert/strict';
import test from 'node:test';
import {
    contestPageReference,
    linkedContestProblems,
    nowcoderProblemUrls,
} from '../contest';

test('recognizes supported contest list pages but not problem pages', () => {
    assert.equal(
        contestPageReference('https://atcoder.jp/contests/abc350/tasks')?.oj,
        'atcoder',
    );
    assert.equal(
        contestPageReference('https://ac.nowcoder.com/acm/contest/127094')?.oj,
        'nowcoder',
    );
    assert.equal(contestPageReference('https://qoj.ac/contest/851')?.oj, 'qoj');
    assert.equal(
        contestPageReference(
            'https://atcoder.jp/contests/abc350/tasks/abc350_a',
        ),
        null,
    );
    assert.equal(
        contestPageReference('https://ac.nowcoder.com/acm/contest/127094/A'),
        null,
    );
    assert.equal(
        contestPageReference('https://qoj.ac/contest/851/problem/2868'),
        null,
    );
});

test('extracts ordered AtCoder and QOJ problem links without duplicates', () => {
    const atcoder = contestPageReference(
        'https://atcoder.jp/contests/abc350/tasks',
    )!;
    assert.deepEqual(
        linkedContestProblems(
            [
                '/contests/abc350/tasks/abc350_a',
                '/contests/abc350/tasks/abc350_a',
                'https://atcoder.jp/contests/abc350/tasks/abc350_b?lang=en',
                '/contests/other/tasks/other_a',
            ],
            atcoder,
        ).map((problem) => problem.url),
        [
            'https://atcoder.jp/contests/abc350/tasks/abc350_a',
            'https://atcoder.jp/contests/abc350/tasks/abc350_b',
        ],
    );
    const qoj = contestPageReference('https://qoj.ac/contest/851')!;
    assert.deepEqual(
        linkedContestProblems(
            [
                '/contest/851/problem/2868',
                '/problem/2868',
                '/contest/851/problem/3000',
            ],
            qoj,
        ).map((problem) => problem.index),
        ['2868', '3000'],
    );
});

test('reads Nowcoder problem-list responses in their official order', () => {
    const contest = contestPageReference(
        'https://ac.nowcoder.com/acm/contest/127094',
    )!;
    assert.deepEqual(
        nowcoderProblemUrls(
            {
                code: 0,
                msg: 'OK',
                data: {
                    data: [
                        { index: 'A', title: 'First', problemId: 1 },
                        { index: 'B', title: 'Second', problemId: 2 },
                    ],
                },
            },
            contest,
        ),
        [
            {
                index: 'A',
                name: 'First',
                url: 'https://ac.nowcoder.com/acm/contest/127094/A',
            },
            {
                index: 'B',
                name: 'Second',
                url: 'https://ac.nowcoder.com/acm/contest/127094/B',
            },
        ],
    );
});
