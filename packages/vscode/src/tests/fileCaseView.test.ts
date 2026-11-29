import { fileCaseView, fileJudgeViews, fileViewMessage } from '../webview/fileCaseView';
import type { Problem, ResultCommand, RunResult } from '../types';

const problem: Problem = {
    name: 'file', url: '', group: '', srcPath: 'case.cpp',
    interactive: false, memoryLimit: 256, timeLimit: 1000,
    tests: [{ id: 1, storage: 'file', input: '', output: '',
        inputFile: '/cache/1.in', outputFile: '/cache/1.out' }],
};
const result: RunResult = {
    id: 1, pass: false, code: 0, signal: null, time: 1,
    timeOut: false, stdout: '', stderr: '', stdoutFile: '/runs/1.out',
};

test('file messages stay small before serialization, preserving verdicts and paths', () => {
    const data = 'large data '.repeat(500_000);
    const message: ResultCommand = {
        command: 'run-single-result', runId: 'current',
        problem: { ...problem, tests: [{ ...problem.tests[0], input: data, output: data,
            sampleGroups: { input: { text: data, groups: [0] }, output: { text: data, groups: [0] } } }] },
        result: { ...result, stdout: data, stderr: data, expectedOutput: data,
            diff: { isMatch: false, summary: data, lines: [], tokenDiff: [] },
            checkerRun: { ...result, command: data, stderr: data },
            failureLocation: '第 12 行不同。' },
    };
    const clean = fileViewMessage(message) as ResultCommand;
    expect(JSON.stringify(clean).length).toBeLessThan(2048);
    expect(clean.problem.tests[0]).toEqual(problem.tests[0]);
    expect(clean.result).toMatchObject({ pass: false, stdout: '', stderr: '',
        stdoutFile: '/runs/1.out', stderrPresent: true, failureLocation: '第 12 行不同。' });
    expect(clean.result.diff).toBeUndefined();
    expect(clean.result.checkerRun).toBeUndefined();
    // Sanitizing a snapshot must never alter the data that the host judges.
    expect(message.problem.tests[0].input).toBe(data);
});

test('restored file views discard old text results and retain output ownership', () => {
    const views = fileJudgeViews({ 'case.cpp': { selectedId: 1, cases: [{
        id: 1, testcase: { ...problem.tests[0], input: 'old input', output: 'old expected' },
        result: { ...result, stdout: 'old actual', checkerError: 'old checker report', checkerVerdict: 'ERR' },
        lastOutput: 'old actual', lastOutputFile: '/runs/previous.out',
    }] } });
    const item = views['case.cpp'].cases[0];
    expect(item.testcase).toEqual(problem.tests[0]);
    expect(item.lastOutput).toBeUndefined();
    expect(item.lastOutputFile).toBe('/runs/previous.out');
    expect(item.result).toMatchObject({ checkerVerdict: 'ERR', checkerError: '判题失败。' });
    expect(JSON.stringify(views)).not.toMatch(/old input|old expected|old actual|old checker report/);
});

test('ordinary text cases keep their editable data and diagnostics', () => {
    const testcase = { id: 2, input: 'text input', output: 'text output' };
    const item = { id: 2, testcase, result: { ...result, stdoutFile: undefined, stderr: 'debug' } };
    expect(fileCaseView(item)).toBe(item);
    const message: ResultCommand = {
        command: 'run-single-result', runId: 'text', problem: { ...problem, tests: [testcase] },
        result: { ...item.result, id: 2 },
    };
    expect((fileViewMessage(message) as ResultCommand).result).toBe(message.result);
});
