import {
    parseCodeforcesContestReference,
    type CodeforcesContestReference,
} from '@cph/protocol';

type ApiProblem = { index?: unknown; name?: unknown; type?: unknown };

export const codeforcesContestPageReference = (
    input: string,
): CodeforcesContestReference | null => {
    const contest = parseCodeforcesContestReference(input);
    if (!contest) return null;
    let pathname: string;
    try {
        pathname = new URL(input).pathname;
    } catch {
        return null;
    }
    return new RegExp(
        `^/${contest.kind}/${contest.contestId}(?:/problems|/attachments(?:/download/[^?#]*)?)?/?$`,
        'i',
    ).test(pathname)
        ? contest
        : null;
};

export const codeforcesProblemUrls = (
    payload: unknown,
    contest: CodeforcesContestReference,
): Array<{ index: string; name: string; url: string }> => {
    const record = payload as {
        status?: unknown;
        comment?: unknown;
        result?: { problems?: ApiProblem[] };
    };
    if (record?.status !== 'OK' || !Array.isArray(record.result?.problems)) {
        throw new Error(
            typeof record?.comment === 'string'
                ? record.comment
                : 'Codeforces did not return a problem list for this contest.',
        );
    }
    const seen = new Set<string>();
    const problems = record.result.problems.flatMap((problem) => {
        if (
            typeof problem.index !== 'string' ||
            typeof problem.name !== 'string' ||
            (problem.type !== undefined && problem.type !== 'PROGRAMMING') ||
            seen.has(problem.index)
        ) {
            return [];
        }
        seen.add(problem.index);
        return [
            {
                index: problem.index,
                name: problem.name,
                url: `https://codeforces.com/${contest.kind}/${contest.contestId}/problem/${encodeURIComponent(problem.index)}`,
            },
        ];
    });
    if (problems.length === 0)
        throw new Error('该 Codeforces 比赛没有可导入的题目。');
    return problems;
};
