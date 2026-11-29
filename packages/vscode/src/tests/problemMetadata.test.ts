import { enrichProblemMetadata } from '../utils/problemMetadata';
import type { Problem } from '../types';

const problem = (url: string): Problem => ({
    name: 'A',
    url,
    interactive: false,
    memoryLimit: 256,
    timeLimit: 1000,
    group: 'Contest',
    tests: [{ input: '1', output: '1', id: 1 }],
    srcPath: 'a.cpp',
});

describe('problem metadata enrichment', () => {
    test('enriches standard Competitive Companion payloads', () => {
        const value = enrichProblemMetadata(
            problem('https://atcoder.jp/contests/abc350/tasks/abc350_a'),
        );
        expect(value.cph).toMatchObject({
            oj: 'atcoder',
            problemId: 'abc350_a',
            contestId: 'abc350',
            index: 'a',
            parser: 'competitive-companion',
        });
    });

    test('preserves richer metadata sent by the bundled parser', () => {
        const value = problem('https://codeforces.com/contest/4/problem/A');
        value.cph = {
            schemaVersion: 1,
            oj: 'codeforces',
            problemId: '4A',
            contestId: '4',
            index: 'A',
            canonicalUrl: 'https://codeforces.com/contest/4/problem/A',
            sourceUrl: 'https://codeforces.com/contest/4/problem/A?locale=en',
            parser: 'cph-browser/codeforces',
            parsedAt: '2026-01-01T00:00:00.000Z',
        };
        expect(enrichProblemMetadata(value).cph?.parser).toBe(
            'cph-browser/codeforces',
        );
    });
});
