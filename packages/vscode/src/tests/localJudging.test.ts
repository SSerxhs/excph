import * as vscode from 'vscode';
import { compileFile, createCompilation, Compilation } from '../compiler';
import { runTestCase } from '../executions';
import { executeCustomChecker } from '../utils/customChecker';
import { getJudgeViewProvider } from '../extension';
import { getProblem, saveProblem } from '../parser';
import { getIgnoreSTDERRORPref } from '../preferences';
import {
    cancelCurrentLocalTest,
    cancelLocalRun,
    compileWithoutRunning,
    getLocalRunState,
    runLocalTests,
} from '../localJudging';
import type { Problem, Run } from '../types';
import { existsSync } from 'fs';
import path from 'path';
import { tmpdir } from 'os';

jest.mock('fs', () => ({
    ...jest.requireActual('fs'),
    existsSync: jest.fn(() => true),
}));

jest.mock(
    'vscode',
    () => ({
        workspace: { openTextDocument: jest.fn() },
        window: {
            showErrorMessage: jest.fn(),
            showInformationMessage: jest.fn(),
        },
    }),
    { virtual: true },
);
jest.mock('../compiler', () => ({
    compileFile: jest.fn(),
    createCompilation: jest.fn(),
}));
jest.mock('../executions', () => ({ runTestCase: jest.fn() }));
jest.mock('../utils/customChecker', () => ({
    executeCustomChecker: jest.fn(),
}));
jest.mock('../extension', () => ({
    getJudgeViewProvider: () => ({ extensionToJudgeViewMessage: mockMessage }),
}));
jest.mock('../parser', () => ({ saveProblem: jest.fn(), getProblem: jest.fn() }));
jest.mock('../utils', () => ({ ocShow: jest.fn(), ocWrite: jest.fn() }));
jest.mock('../preferences', () => ({
    getIgnoreSTDERRORPref: jest.fn(() => false),
    getTimeOutPref: () => 3000,
}));
jest.mock('../i18n', () => ({
    __esModule: true,
    default: (_key: string, text: string) => text,
}));

const mockMessage = jest.fn();
const baseRun: Run = {
    stdout: 'ok',
    stderr: '',
    code: 0,
    signal: null,
    time: 1,
    timeOut: false,
};
const problem = (): Problem => ({
    name: 'local',
    url: '',
    srcPath: 'C:\\source\\main.cpp',
    group: '',
    interactive: false,
    memoryLimit: 256,
    timeLimit: 1000,
    tests: [
        { id: 1, input: 'first', output: 'ok' },
        { id: 2, input: 'second', output: 'ok' },
    ],
});
const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
        resolve = done;
    });
    return { promise, resolve };
};

describe('Full local judging orchestration', () => {
    let program: Compilation;
    test('uses the selected second command for compilation and publishes its run profile', async () => {
        await runLocalTests(problem(), undefined, 2);
        expect(createCompilation).toHaveBeenCalledWith(problem().srcPath, 2);
        expect(mockMessage).toHaveBeenCalledWith(expect.objectContaining({
            command: 'local-run-state',
            state: expect.objectContaining({phase: 'compiling', runProfile: 2}),
        }));
    });
    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(getProblem).mockImplementation(() => {
            const saved = jest.mocked(saveProblem).mock.calls.at(-1)?.[1];
            return saved
                ? { ...saved, tests: saved.tests.map((test) => ({ ...test })) }
                : null;
        });
        globalThis.logger = { error: jest.fn(), log: jest.fn() };
        program = {
            srcPath: problem().srcPath,
            binPath: 'C:\\owned\\main.bin',
            language: {
                name: 'cpp',
                compiler: 'g++',
                args: [],
                skipCompile: false,
            },
            onlineJudge: false,
            outputArg: '-o',
            dispose: jest.fn(),
        };
        jest.mocked(createCompilation).mockReturnValue(program);
        jest.mocked(compileFile).mockResolvedValue(true);
        jest.mocked(runTestCase).mockImplementation(async () => ({
            ...baseRun,
        }));
        jest.mocked(getIgnoreSTDERRORPref).mockReturnValue(false);
        jest.mocked(existsSync).mockReturnValue(true);
        jest.mocked(vscode.workspace.openTextDocument).mockResolvedValue({
            save: jest.fn().mockResolvedValue(true),
        } as unknown as vscode.TextDocument);
    });

    test('saves/compiles once, judges all cases, publishes correlated results, then cleans', async () => {
        const results = await runLocalTests(problem());
        expect(results?.map((result) => result.pass)).toEqual([true, true]);
        expect(saveProblem).toHaveBeenCalledTimes(1);
        expect(compileFile).toHaveBeenCalledTimes(1);
        expect(program.dispose).toHaveBeenCalledTimes(1);
        const messages = mockMessage.mock.calls.map(([message]) => message);
        const resultsMessages = messages.filter(
            (message) => message.command === 'run-single-result',
        );
        expect(resultsMessages).toHaveLength(2);
        expect(resultsMessages[0].runId).toBe(resultsMessages[1].runId);
        expect(resultsMessages[0].runId).toEqual(expect.any(String));
        expect(
            messages
                .filter(
                    (message) =>
                        message.command === 'local-run-state' &&
                        message.state.phase !== 'idle',
                )
                .map((message) => [
                    message.state.phase,
                    message.state.pendingCaseIds,
                ]),
        ).toEqual([
            ['compiling', [1, 2]],
            ['running', [2]],
            ['running', []],
        ]);
        expect(messages[messages.length - 1]).toEqual({
            command: 'local-run-state',
            state: { phase: 'idle' },
        });
    });

    test('ML survives result delivery without enforcing the problem memory limit', async () => {
        const tinyLimit = { ...problem(), memoryLimit: 1 };
        jest.mocked(runTestCase).mockResolvedValue({
            ...baseRun,
            peakMemoryBytes: 64 * 1048576,
        });
        const results = await runLocalTests(tinyLimit);
        expect(
            results?.map((item) => [item.pass, item.peakMemoryBytes]),
        ).toEqual([
            [true, 64 * 1048576],
            [true, 64 * 1048576],
        ]);
        expect(
            mockMessage.mock.calls.find(
                ([message]) => message.command === 'run-single-result',
            )?.[0].result.peakMemoryBytes,
        ).toBe(64 * 1048576);
    });

    test('full cancellation stops the batch', async () => {
        const started = deferred<void>();
        const output = deferred<Run>();
        jest.mocked(runTestCase).mockImplementationOnce(() => {
            started.resolve();
            return output.promise;
        });
        const task = runLocalTests(problem());
        await started.promise;
        cancelLocalRun();
        expect(getLocalRunState().phase).toBe('cancelling');
        output.resolve({ ...baseRun, cancelled: true });
        const results = await task;
        expect(runTestCase).toHaveBeenCalledTimes(1);
        expect(results?.[0]).toMatchObject({ pass: null, cancelled: true });
        expect(program.dispose).toHaveBeenCalledTimes(1);
        expect(getLocalRunState().phase).toBe('idle');
    });

    test('stopping the active testcase continues with the next case', async () => {
        const started = deferred<void>();
        const output = deferred<Run>();
        jest.mocked(runTestCase).mockImplementationOnce(() => {
            started.resolve();
            return output.promise;
        });
        const task = runLocalTests(problem());
        await started.promise;
        cancelCurrentLocalTest();
        expect(getLocalRunState().phase).toBe('cancelling');
        output.resolve({ ...baseRun, cancelled: true });
        const results = await task;
        expect(runTestCase).toHaveBeenCalledTimes(2);
        expect(results?.map((result) => result.pass)).toEqual([null, true]);
    });

    test('a testcase TLE does not cancel the next testcase', async () => {
        jest.mocked(runTestCase).mockResolvedValueOnce({
            ...baseRun,
            code: null,
            signal: 'SIGTERM',
            timeOut: true,
        });
        const results = await runLocalTests(problem());
        expect(results?.map((result) => result.pass)).toEqual([false, true]);
        expect(runTestCase).toHaveBeenCalledTimes(2);
    });

    test('a real infinite loop times out, runs the next case and releases judging', async () => {
        const actual =
            jest.requireActual<typeof import('../executions')>('../executions');
        program = {
            ...program,
            srcPath: path.join(tmpdir(), 'local-limit.js'),
            language: {
                name: 'js',
                compiler: process.execPath,
                args: ['-e', 'while(true) {}'],
                skipCompile: true,
            },
        };
        jest.mocked(createCompilation).mockReturnValue(program);
        jest.mocked(runTestCase).mockImplementationOnce(actual.runTestCase);
        const results = await runLocalTests({
            ...problem(),
            localTimeLimitMs: 100,
        });
        expect(results?.[0]).toMatchObject({ pass: false, timeOut: true });
        expect(results?.[0].cancelled).toBeUndefined();
        expect(results?.[1].pass).toBe(true);
        expect(results?.[0].time).toBeLessThan(2000);
        expect(
            jest.mocked(runTestCase).mock.calls.map((call) => call[3]),
        ).toEqual([100, 100]);
        expect(getLocalRunState()).toEqual({ phase: 'idle' });
        expect(program.dispose).toHaveBeenCalledTimes(1);
    }, 10000);

    test.each([
        { code: 42, signal: null },
        { code: null, signal: 'SIGSEGV' },
        { code: 3221225477, signal: null },
    ])(
        'publishes an explicit RE result even without any output (%j)',
        async (termination) => {
            jest.mocked(runTestCase).mockResolvedValueOnce({
                ...baseRun,
                ...termination,
                stdout: '',
                stderr: '',
            });
            const results = await runLocalTests(problem());
            expect(results?.[0]).toMatchObject({
                pass: false,
                runtimeError: true,
                stdout: '',
                stderr: '',
                ...termination,
            });
            expect(mockMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    command: 'run-single-result',
                    result: expect.objectContaining({
                        runtimeError: true,
                        ...termination,
                    }),
                }),
            );
            expect(results?.[1].pass).toBe(true);
            expect(getLocalRunState().phase).toBe('idle');
        },
    );

    test('overlapping Run All, single-case, and compile-only commands cannot compete', async () => {
        const started = deferred<void>();
        const compiled = deferred<boolean>();
        jest.mocked(compileFile).mockImplementationOnce(() => {
            started.resolve();
            return compiled.promise;
        });
        const first = runLocalTests(problem());
        await started.promise;
        await runLocalTests(problem(), 1);
        await compileWithoutRunning('C:\\other\\main.cpp');
        expect(compileFile).toHaveBeenCalledTimes(1);
        expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(2);
        cancelLocalRun();
        compiled.resolve(true);
        expect(await first).toBeUndefined();
        expect(runTestCase).not.toHaveBeenCalled();
        expect(program.dispose).toHaveBeenCalledTimes(1);
        await runLocalTests(problem(), 2);
        expect(runTestCase).toHaveBeenCalledTimes(1);
    });

    test('testcase edits during compilation do not change the running snapshot', async () => {
        const original = problem();
        jest.mocked(compileFile).mockImplementationOnce(async () => {
            original.tests[0].input = 'changed';
            original.tests.pop();
            original.customCheckerPath = 'other.py';
            return true;
        });
        expect(await runLocalTests(original)).toHaveLength(2);
        expect(
            jest.mocked(runTestCase).mock.calls.map((call) => call[1]),
        ).toEqual(['first', 'second']);
        expect(executeCustomChecker).not.toHaveBeenCalled();
    });

    test('compile failure still cleans the run directory and releases UI state', async () => {
        jest.mocked(compileFile).mockResolvedValueOnce(false);
        expect(await runLocalTests(problem())).toBeUndefined();
        expect(program.dispose).toHaveBeenCalledTimes(1);
        expect(runTestCase).not.toHaveBeenCalled();
        expect(getLocalRunState()).toEqual({ phase: 'idle' });
    });

    test('save failure cannot run an old binary', async () => {
        jest.mocked(vscode.workspace.openTextDocument).mockResolvedValueOnce({
            save: jest.fn().mockResolvedValue(false),
        } as unknown as vscode.TextDocument);
        expect(await runLocalTests(problem())).toBeUndefined();
        expect(compileFile).not.toHaveBeenCalled();
        expect(createCompilation).not.toHaveBeenCalled();
        expect(program.dispose).not.toHaveBeenCalled();
        expect(vscode.window.showErrorMessage).toHaveBeenCalled();
    });

    test('unreadable saved testcase data stops before compilation', async () => {
        jest.mocked(getProblem).mockReturnValueOnce(null);
        expect(await runLocalTests(problem())).toBeUndefined();
        expect(saveProblem).toHaveBeenCalledTimes(1);
        expect(createCompilation).not.toHaveBeenCalled();
        expect(runTestCase).not.toHaveBeenCalled();
        expect(getLocalRunState()).toEqual({ phase: 'idle' });
        expect(vscode.window.showErrorMessage).toHaveBeenCalled();
    });

    test('an invalid testcase ID is reported before saving or compiling', async () => {
        expect(await runLocalTests(problem(), 999)).toBeUndefined();
        expect(saveProblem).not.toHaveBeenCalled();
        expect(createCompilation).not.toHaveBeenCalled();
        expect(vscode.window.showErrorMessage).toHaveBeenCalled();
    });

    test('the cache key is created only after the document is saved', async () => {
        await runLocalTests(problem(), 1);
        expect(
            jest.mocked(createCompilation).mock.invocationCallOrder[0],
        ).toBeGreaterThan(
            jest.mocked(vscode.workspace.openTextDocument).mock
                .invocationCallOrder[0],
        );
    });

    test('checker timeout leaves contestant exit information intact', async () => {
        jest.mocked(executeCustomChecker).mockResolvedValueOnce({
            ...baseRun,
            command: 'checker.py',
            code: null,
            signal: 'SIGTERM',
            timeOut: true,
        });
        const result = (
            await runLocalTests(
                { ...problem(), customCheckerPath: 'checker.py' },
                1,
            )
        )?.[0];
        expect(result).toMatchObject({
            pass: null,
            checkerError: '判题脚本运行超时。',
            code: 0,
            signal: null,
            timeOut: false,
        });
    });

    test('a missing checker is an infrastructure error, not a wrong answer', async () => {
        jest.mocked(existsSync).mockReturnValue(false);
        const result = (
            await runLocalTests(
                { ...problem(), customCheckerPath: 'missing.py' },
                1,
            )
        )?.[0];
        expect(result).toMatchObject({ pass: null, code: 0, signal: null });
        expect(result?.checkerError).toContain('找不到判题脚本');
        expect(executeCustomChecker).not.toHaveBeenCalled();
    });

    test('checker setup failure preserves the solution result and reports the cause', async () => {
        jest.mocked(executeCustomChecker).mockRejectedValueOnce(
            new Error('disk full'),
        );
        const result = (
            await runLocalTests(
                { ...problem(), customCheckerPath: 'checker.py' },
                1,
            )
        )?.[0];
        expect(result).toMatchObject({ pass: null, code: 0, stdout: 'ok' });
        expect(result?.checkerError).toContain('disk full');
        expect(program.dispose).toHaveBeenCalledTimes(1);
    });

    test('Stop while checking does not start later cases or overwrite contestant signal', async () => {
        const started = deferred<void>();
        const checked = deferred<import('../types').CustomCheckerRun>();
        jest.mocked(executeCustomChecker).mockImplementationOnce(() => {
            started.resolve();
            return checked.promise;
        });
        const task = runLocalTests({
            ...problem(),
            customCheckerPath: 'checker.py',
        });
        await started.promise;
        cancelLocalRun();
        checked.resolve({
            ...baseRun,
            command: 'checker.py',
            cancelled: true,
            signal: 'SIGTERM',
        });
        const results = await task;
        expect(results).toHaveLength(1);
        expect(results?.[0]).toMatchObject({
            pass: null,
            cancelled: true,
            signal: null,
            code: 0,
        });
        expect(runTestCase).toHaveBeenCalledTimes(1);
    });
    test('nonzero checker exit retains the documented mismatch convention', async () => {
        jest.mocked(executeCustomChecker).mockResolvedValueOnce({
            ...baseRun,
            command: 'checker.py',
            code: 2,
        });
        const result = (
            await runLocalTests(
                { ...problem(), customCheckerPath: 'checker.py' },
                1,
            )
        )?.[0];
        expect(result?.pass).toBe(false);
        expect(result?.checkerError).toBeUndefined();
        expect(result?.signal).toBeNull();
    });

    test.each(['ncmp', 'nyesno', 'rcmp4', 'rcmp6', 'rcmp9'] as const)(
        '%s publishes ERR for invalid reference and continues the batch',
        async (checker) => {
            const valid = checker === 'nyesno' ? 'YES' : '1';
            jest.mocked(runTestCase).mockImplementation(async () => ({
                ...baseRun,
                stdout: valid,
            }));
            const results = await runLocalTests({
                ...problem(),
                customCheckerPath: `builtin:${checker}`,
                tests: [
                    { id: 1, input: '', output: `${valid} invalid` },
                    { id: 2, input: '', output: valid },
                ],
            });
            expect(results?.[0]).toMatchObject({
                pass: null,
                checkerVerdict: 'ERR',
                checkerError: expect.stringContaining('预期输出'),
                checkerRun: { code: 3 },
                code: 0,
                signal: null,
                timeOut: false,
                runtimeError: false,
            });
            expect(results?.[1].pass).toBe(true);
            expect(results?.[1].checkerVerdict).toBeUndefined();
            expect(mockMessage).toHaveBeenCalledWith(
                expect.objectContaining({
                    command: 'run-single-result',
                    result: expect.objectContaining({ checkerVerdict: 'ERR' }),
                }),
            );
        },
    );

    test('custom checker _fail is ERR while preserving contestant process status', async () => {
        jest.mocked(executeCustomChecker).mockResolvedValueOnce({
            ...baseRun,
            command: 'checker.py',
            code: 3,
            stderr: 'bad checker data',
        });
        const result = (
            await runLocalTests(
                { ...problem(), customCheckerPath: 'checker.py' },
                1,
            )
        )?.[0];
        expect(result).toMatchObject({
            pass: null,
            checkerVerdict: 'ERR',
            checkerError: expect.stringContaining('_fail'),
            checkerRun: { code: 3, stderr: 'bad checker data' },
            code: 0,
            signal: null,
            timeOut: false,
            runtimeError: false,
        });
    });

    test.each([false, true])(
        'stderr does not turn WA into RE (ignore=%s)',
        async (ignore) => {
            jest.mocked(getIgnoreSTDERRORPref).mockReturnValue(ignore);
            jest.mocked(runTestCase).mockResolvedValueOnce({
                ...baseRun,
                stdout: 'wrong',
                stderr: 'debug',
            });
            expect((await runLocalTests(problem(), 1))?.[0]).toMatchObject({
                pass: false,
                runtimeError: false,
                stderr: 'debug',
            });
        },
    );

    test.each([false, true])(
        'stderr preserves AC and only controls the note (ignore=%s)',
        async (ignore) => {
            jest.mocked(getIgnoreSTDERRORPref).mockReturnValue(ignore);
            jest.mocked(runTestCase).mockResolvedValueOnce({
                ...baseRun,
                stderr: 'debug',
            });
            expect((await runLocalTests(problem(), 1))?.[0]).toMatchObject({
                pass: true,
                runtimeError: false,
                stderr: 'debug',
                stderrWarning: !ignore,
            });
        },
    );

    test('stderr still allows a custom checker to judge stdout', async () => {
        jest.mocked(runTestCase).mockResolvedValueOnce({
            ...baseRun,
            stderr: 'debug',
        });
        jest.mocked(executeCustomChecker).mockResolvedValueOnce({
            ...baseRun,
            command: 'checker.py',
        });
        const result = (
            await runLocalTests(
                { ...problem(), customCheckerPath: 'checker.py' },
                1,
            )
        )?.[0];
        expect(executeCustomChecker).toHaveBeenCalled();
        expect(result).toMatchObject({
            pass: true,
            runtimeError: false,
            stderrWarning: true,
        });
    });

    test('compile-only retains its successful output but still releases ownership', async () => {
        expect(await compileWithoutRunning(problem().srcPath)).toBe(
            program.binPath,
        );
        expect(program.dispose).not.toHaveBeenCalled();
        expect(getLocalRunState().phase).toBe('idle');
        expect(getJudgeViewProvider).toBeDefined();
    });
});
