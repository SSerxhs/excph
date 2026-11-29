import { parseContestReference, type ContestReference } from '@cph/protocol';
import { codeforcesContestPageReference } from './codeforcesContest';

export type ContestProblemLink = {
    index: string;
    name: string;
    url: string;
};

const escapeRegExp = (value: string): string =>
    value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const contestPageReference = (
    input: string,
): ContestReference | null => {
    const codeforces = codeforcesContestPageReference(input);
    if (codeforces) {
        return {
            oj: 'codeforces',
            contestId: codeforces.contestId,
            kind: codeforces.kind,
            url: `https://codeforces.com/${codeforces.kind}/${codeforces.contestId}`,
        };
    }
    const contest = parseContestReference(input);
    if (!contest) return null;
    let url: URL;
    try {
        url = new URL(input);
    } catch {
        return null;
    }
    const id = escapeRegExp(contest.contestId);
    switch (contest.oj) {
        case 'atcoder':
            return new RegExp(`^/contests/${id}(?:/tasks)?/?$`, 'i').test(
                url.pathname,
            )
                ? contest
                : null;
        case 'nowcoder':
            return new RegExp(`^/acm/contest/${id}/?$`, 'i').test(
                url.pathname,
            ) && !url.searchParams.has('problemId')
                ? contest
                : null;
        case 'qoj':
            return new RegExp(`^/contest/${id}/?$`, 'i').test(url.pathname)
                ? contest
                : null;
        default:
            return null;
    }
};

export const linkedContestProblems = (
    hrefs: readonly string[],
    contest: ContestReference,
): ContestProblemLink[] => {
    const seen = new Set<string>();
    const result: ContestProblemLink[] = [];
    const contestId = escapeRegExp(contest.contestId);
    for (const href of hrefs) {
        let url: URL;
        try {
            url = new URL(href, contest.url);
        } catch {
            continue;
        }
        let index: string | undefined;
        if (contest.oj === 'atcoder' && url.hostname === 'atcoder.jp') {
            const match = url.pathname.match(
                new RegExp(
                    `^/contests/${contestId}/tasks/([A-Za-z0-9_-]+)/?$`,
                    'i',
                ),
            );
            if (match) index = match[1];
        } else if (
            contest.oj === 'qoj' &&
            url.hostname === new URL(contest.url).hostname
        ) {
            const match = url.pathname.match(
                new RegExp(`^/contest/${contestId}/problem/(\\d+)/?$`, 'i'),
            );
            if (match) index = match[1];
        }
        if (!index) continue;
        const canonical = `${url.origin}${url.pathname}`;
        if (seen.has(canonical)) continue;
        seen.add(canonical);
        result.push({ index, name: index, url: canonical });
    }
    if (result.length === 0)
        throw new Error(
            `${contest.oj} 比赛页面中没有可导入的题目。`,
        );
    return result;
};

export const nowcoderProblemUrls = (
    payload: unknown,
    contest: ContestReference,
): ContestProblemLink[] => {
    const record = payload as {
        code?: unknown;
        msg?: unknown;
        data?: { data?: unknown[] };
    };
    if (record?.code !== 0 || !Array.isArray(record.data?.data)) {
        throw new Error(
            typeof record?.msg === 'string'
                ? record.msg
                : 'Nowcoder did not return a problem list for this contest.',
        );
    }
    const seen = new Set<string>();
    const result = record.data.data.flatMap((item) => {
        const problem = item as { index?: unknown; title?: unknown };
        if (
            typeof problem.index !== 'string' ||
            problem.index.length === 0 ||
            seen.has(problem.index)
        )
            return [];
        seen.add(problem.index);
        return [
            {
                index: problem.index,
                name:
                    typeof problem.title === 'string'
                        ? problem.title
                        : problem.index,
                url: `https://ac.nowcoder.com/acm/contest/${contest.contestId}/${encodeURIComponent(problem.index)}`,
            },
        ];
    });
    if (result.length === 0)
        throw new Error('该牛客比赛没有可导入的题目。');
    return result;
};
