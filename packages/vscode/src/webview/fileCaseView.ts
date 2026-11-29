import type { Case, Problem, ProblemJudgeView, RunResult, TestCase, VSToWebViewMessage } from '../types';

export const isFileTestcase = (testcase: TestCase): boolean =>
    testcase.storage === 'file' || Boolean(testcase.inputFile || testcase.outputFile);

/** File data belongs to the host; only cache paths enter the webview. */
export const fileTestcaseView = (testcase: TestCase): TestCase => {
    if (!isFileTestcase(testcase)) return testcase;
    return {
        id: testcase.id,
        storage: 'file',
        input: '',
        output: '',
        ...(testcase.inputFile !== undefined ? { inputFile: testcase.inputFile } : {}),
        ...(testcase.outputFile !== undefined ? { outputFile: testcase.outputFile } : {}),
    };
};

export const fileProblemView = (problem: Problem): Problem => ({
    ...problem,
    tests: problem.tests.map(fileTestcaseView),
});

/** Keep verdicts and process status without copying output or checker reports. */
export const fileResultView = (result: RunResult): RunResult => ({
    id: result.id,
    pass: result.pass,
    stdout: '',
    stdoutFile: result.stdoutFile,
    stderr: '',
    stderrPresent: result.stderrPresent ?? Boolean(result.stderr),
    stderrWarning: result.stderrWarning ?? Boolean(result.stderrPresent || result.stderr),
    code: result.code,
    signal: result.signal,
    time: result.time,
    timeOut: result.timeOut,
    outputLimitExceeded: result.outputLimitExceeded,
    peakMemoryBytes: result.peakMemoryBytes,
    cancelled: result.cancelled,
    runtimeError: result.runtimeError,
    error: result.error?.slice(0, 2048),
    exitDescription: result.exitDescription?.slice(0, 2048),
    checkerVerdict: result.checkerVerdict,
    checkerError: result.checkerError ? '判题失败。' : undefined,
    failureLocation: result.failureLocation?.slice(0, 256),
});

export const fileCaseView = (item: Case): Case => {
    const testcase = fileTestcaseView(item.testcase);
    if (!isFileTestcase(testcase) && !item.result?.stdoutFile && !item.lastOutputFile)
        return item;
    const view = {
        ...item,
        testcase,
        result: item.result ? fileResultView(item.result) : null,
    };
    delete view.lastOutput;
    return view;
};

export const fileJudgeViews = (
    views: Record<string, ProblemJudgeView>,
): Record<string, ProblemJudgeView> => Object.fromEntries(
    Object.entries(views).map(([source, view]) => [source, {
        ...view,
        cases: view.cases.map(fileCaseView),
    }]),
);

/** Apply before buffering/postMessage and before restoring frontend state. */
export const fileViewMessage = (message: VSToWebViewMessage): VSToWebViewMessage => {
    if (!('problem' in message) || !message.problem) return message;
    const problem = fileProblemView(message.problem);
    if (message.command === 'run-single-result') {
        const testcase = message.problem.tests.find((test) => test.id === message.result.id);
        if (message.result.stdoutFile || (testcase && isFileTestcase(testcase)))
            return { ...message, problem, result: fileResultView(message.result) };
    }
    return { ...message, problem };
};
