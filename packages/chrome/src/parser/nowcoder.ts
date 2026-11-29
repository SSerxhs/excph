import {
    createCphProblemMetadata,
    identifyParseProblem,
    type ParsedTask,
} from '@cph/protocol';
import { taskClassName } from './dom';
import { outputFormatFromHtml } from './outputFormat';

type NowcoderPracticePayload = {
    code?: number;
    msg?: string;
    data?: {
        question?: {
            title?: string;
            timeLimit?: number;
            memoryLimit?: number;
            outputDesc?: string;
            samples?: Array<{ input?: string; output?: string }>;
        };
        codingProblem?: {
            title?: string;
            timeLimit?: number;
            memoryLimit?: number;
            testCasesExt?: string;
            inputSample?: string;
            outputSample?: string;
            outputDesc?: string;
        };
    };
};

const practiceTests = (
    payload: NowcoderPracticePayload,
): Array<{ input: string; output: string }> => {
    const direct = payload.data?.question?.samples ?? [];
    if (direct.length > 0) {
        return direct.map((sample) => ({
            input: sample.input ?? '',
            output: sample.output ?? '',
        }));
    }
    const encoded = payload.data?.codingProblem?.testCasesExt;
    if (encoded) {
        try {
            const samples = (
                JSON.parse(encoded) as {
                    samples?: Array<{ input?: string; output?: string }>;
                }
            ).samples;
            if (samples?.length) {
                return samples.map((sample) => ({
                    input: sample.input ?? '',
                    output: sample.output ?? '',
                }));
            }
        } catch {
            // Fall back to the single sample fields below.
        }
    }
    const input = payload.data?.codingProblem?.inputSample;
    const output = payload.data?.codingProblem?.outputSample;
    return input !== undefined && output !== undefined
        ? [{ input, output }]
        : [];
};

export const buildNowcoderPracticeTask = (
    payload: NowcoderPracticePayload,
    url: URL,
): ParsedTask => {
    const identity = identifyParseProblem(url.href);
    const metadata = createCphProblemMetadata(
        url.href,
        'cph-browser/nowcoder-practice-api',
    );
    if (!identity || identity.oj !== 'nowcoder' || !metadata)
        throw new Error('unsupported_problem_url');
    if (payload.code !== undefined && payload.code !== 0)
        throw new Error(
            `parser_outdated: 牛客题目信息接口返回 ${payload.msg ?? payload.code}`,
        );
    const problem = payload.data?.codingProblem;
    const question = payload.data?.question;
    const name = (
        question?.title ??
        problem?.title ??
        identity.problemId
    ).trim();
    const tests = practiceTests(payload);
    if (tests.length === 0)
        throw new Error('parser_outdated: 牛客题目接口没有返回样例。');
    const seconds = Number(question?.timeLimit ?? problem?.timeLimit);
    const memoryKb = Number(question?.memoryLimit ?? problem?.memoryLimit);
    const outputFormat = outputFormatFromHtml(question?.outputDesc ?? problem?.outputDesc);
    return {
        name,
        group: '牛客题霸',
        url: identity.canonicalUrl,
        interactive: false,
        memoryLimit:
            Number.isFinite(memoryKb) && memoryKb > 0
                ? Math.max(1, Math.round(memoryKb / 1024))
                : 256,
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

export const fetchNowcoderPracticeTask = async (
    url: URL,
): Promise<ParsedTask> => {
    const identity = identifyParseProblem(url.href);
    if (
        !identity ||
        identity.oj !== 'nowcoder' ||
        !/^\/practice\/[a-f0-9]{32}\/?$/i.test(url.pathname)
    ) {
        throw new Error('unsupported_problem_url');
    }
    const endpoint = new URL(
        `/practice/terminal/${encodeURIComponent(identity.problemId)}`,
        url.origin,
    );
    const response = await fetch(endpoint, {
        credentials: 'include',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    if (!response.ok)
        throw new Error(`parser_http_${response.status}: 牛客题霸`);
    return buildNowcoderPracticeTask(
        (await response.json()) as NowcoderPracticePayload,
        url,
    );
};
