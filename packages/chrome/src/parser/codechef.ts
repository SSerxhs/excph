import {
    createCphProblemMetadata,
    identifyParseProblem,
    type ParsedTask,
} from '@cph/protocol';
import { taskClassName } from './dom';
import { outputFormatFromHtml } from './outputFormat';

type CodeChefProblemPayload = {
    status?: string;
    message?: string;
    problem_code?: string;
    problem_name?: string;
    max_timelimit?: string | number;
    body?: string;
    problemComponents?: {
        outputFormat?: string;
        sampleTestCases?: Array<{
            input?: string;
            output?: string;
            isDeleted?: boolean;
        }>;
    };
};

export const buildCodeChefTask = (
    payload: CodeChefProblemPayload,
    url: URL,
): ParsedTask => {
    const identity = identifyParseProblem(url.href);
    const metadata = createCphProblemMetadata(
        url.href,
        'cph-browser/codechef-api',
    );
    if (!identity || identity.oj !== 'codechef' || !metadata)
        throw new Error('unsupported_problem_url');
    if (payload.status && payload.status !== 'success')
        throw new Error(
            `parser_outdated: CodeChef 题目接口返回异常（${payload.message ?? payload.status}）`,
        );
    const problemCode = payload.problem_code ?? identity.problemId;
    const problemName = payload.problem_name?.trim() ?? problemCode;
    const name = `${problemCode} - ${problemName}`;
    const tests = (payload.problemComponents?.sampleTestCases ?? [])
        .filter((sample) => !sample.isDeleted)
        .map((sample) => ({
            input: sample.input ?? '',
            output: sample.output ?? '',
        }));
    const seconds = Number(payload.max_timelimit);
    const outputFormat = outputFormatFromHtml(payload.problemComponents?.outputFormat) ??
        outputFormatFromHtml(payload.body, true);
    return {
        name,
        group: identity.contestId ?? 'CodeChef',
        url: identity.canonicalUrl,
        interactive: false,
        // CodeChef's current problem client exposes a platform-wide 1.5 GiB
        // memory limit constant and a per-problem max_timelimit in seconds.
        memoryLimit: 1536,
        timeLimit:
            Number.isFinite(seconds) && seconds > 0
                ? Math.round(seconds * 1000)
                : 1000,
        tests,
        ...(outputFormat ? { outputFormat } : {}),
        testType: 'single',
        input: { type: 'stdin' },
        output: { type: 'stdout' },
        languages: {
            java: { mainClass: 'Main', taskClass: taskClassName(name) },
        },
        batch: { id: crypto.randomUUID(), size: 1 },
        cph: metadata,
    };
};

export const fetchCodeChefTask = async (url: URL): Promise<ParsedTask> => {
    const identity = identifyParseProblem(url.href);
    if (!identity || identity.oj !== 'codechef')
        throw new Error('unsupported_problem_url');
    const contest = identity.contestId ?? 'PRACTICE';
    const endpoint = new URL(
        `/api/contests/${encodeURIComponent(contest)}/problems/${encodeURIComponent(identity.problemId)}`,
        url.origin,
    );
    const response = await fetch(endpoint, {
        credentials: 'include',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    if (!response.ok)
        throw new Error(`parser_http_${response.status}: CodeChef`);
    return buildCodeChefTask(
        (await response.json()) as CodeChefProblemPayload,
        url,
    );
};
