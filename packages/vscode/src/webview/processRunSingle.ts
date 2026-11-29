import type { Compilation } from '../compiler';
import type { LocalRun } from '../localRunController';
import type { Problem, RunResult, TestCase, CustomCheckerRun } from '../types';
import { runTestCase } from '../executions';
import { executeCustomChecker } from '../utils/customChecker';
import {
    builtinCheckerIdFromPath,
    runBuiltinChecker,
} from '../builtinCheckers';
import { getIgnoreSTDERRORPref, getTimeOutPref } from '../preferences';
import { elapsedMilliseconds, monotonicNow } from '../utils/timing';
import { existsSync } from 'fs';
import { readTestcaseField, resolveTestcaseFieldPath } from '../parser';
import { runBuiltinFileChecker } from '../utils/builtinFileChecker';

export const judgeTestCase = async (
    program: Compilation,
    problem: Problem,
    testCase: TestCase,
    context: LocalRun,
    onChecking: () => void,
): Promise<RunResult> => {
    const ignoreStderr = getIgnoreSTDERRORPref();
    const fileMode =
        testCase.storage === 'file' ||
        Boolean(testCase.inputFile || testCase.outputFile);
    let inputFile: string | undefined;
    let outputFile: string | undefined;
    let input = testCase.input;
    let expected = testCase.output;
    let run;
    try {
        if (fileMode) {
            inputFile = resolveTestcaseFieldPath(
                program.srcPath,
                testCase,
                'input',
            );
            outputFile = resolveTestcaseFieldPath(
                program.srcPath,
                testCase,
                'output',
            );
            if (!inputFile)
                input = readTestcaseField(
                    program.srcPath,
                    testCase,
                    'input',
                ).toString('utf8');
            if (!outputFile)
                expected = readTestcaseField(
                    program.srcPath,
                    testCase,
                    'output',
                ).toString('utf8');
        }
        run = await runTestCase(
            program,
            input,
            context,
            problem.localTimeLimitMs,
            fileMode ? { inputFile, fileOutput: true } : undefined,
        );
    } catch (error) {
        return {
            id: testCase.id,
            pass: null,
            stdout: '',
            stderr: '',
            code: null,
            signal: null,
            time: 0,
            timeOut: false,
            runtimeError: true,
            error: `无法运行测试点：${String(error)}`,
        };
    }
    const didError =
        run.code !== 0 || run.signal !== null || Boolean(run.error);
    let pass: boolean | null = false;
    let checkerRun: CustomCheckerRun | undefined;
    let checkerError: string | undefined;
    let checkerVerdict: 'ERR' | undefined;
    let failureLocation: string | undefined;
    const checkerPath = problem.customCheckerPath?.trim() ?? '';
    const builtin = builtinCheckerIdFromPath(checkerPath);

    if (run.cancelled || context.cancelled) {
        run.cancelled = true;
        pass = null;
    } else if (!run.timeOut && !didError) {
        if (builtin) {
            const begin = monotonicNow();
            let checked;
            try {
                if (fileMode) onChecking();
                checked = fileMode
                    ? await runBuiltinFileChecker(
                          builtin,
                          outputFile
                              ? { file: outputFile }
                              : { text: expected },
                          { file: run.stdoutFile! },
                          context,
                          {
                              input: inputFile
                                  ? { file: inputFile }
                                  : { text: input },
                              timeoutMs: getTimeOutPref(),
                          },
                      )
                    : runBuiltinChecker(builtin, expected, run.stdout);
            } catch (error) {
                checked = {
                    pass: false,
                    verdict: 'ERR' as const,
                    message: '无法读取判题数据文件。',
                };
                globalThis.logger.error('无法读取判题数据文件', error);
            }
            checkerRun = {
                command: checkerPath || 'builtin:trimcmp',
                stdout: fileMode ? '' : checked.message,
                stderr: '',
                code: checked.verdict === 'ERR' ? 3 : checked.pass ? 0 : 1,
                signal: null,
                time: elapsedMilliseconds(begin),
                timeOut: false,
            };
            if ('cancelled' in checked && checked.cancelled) {
                run.cancelled = true;
                pass = null;
            } else if (checked.verdict === 'ERR') {
                checkerVerdict = 'ERR';
                checkerError = checked.message;
                pass = null;
            } else {
                pass = checked.pass;
                failureLocation =
                    fileMode && !checked.pass ? checked.location : undefined;
            }
        } else {
            onChecking();
            if (!existsSync(checkerPath)) {
                checkerError = `找不到判题脚本：${checkerPath}`;
            } else {
                try {
                    checkerRun = await executeCustomChecker(
                        checkerPath,
                        input,
                        run.stdout,
                        context,
                        fileMode
                            ? { inputFile, outputFile: run.stdoutFile }
                            : undefined,
                    );
                } catch (error) {
                    checkerError = `无法运行判题脚本：${String(error)}`;
                    globalThis.logger.error(checkerError);
                }
            }
            if (!checkerRun) {
                pass = null;
            } else {
                if (checkerRun.cancelled || context.cancelled) {
                    run.cancelled = true;
                    pass = null;
                } else if (
                    checkerRun.timeOut ||
                    checkerRun.error ||
                    checkerRun.signal ||
                    checkerRun.code === null
                ) {
                    checkerError = checkerRun.timeOut
                        ? '判题脚本运行超时。'
                        : checkerRun.error ??
                          `判题脚本运行失败（${
                              checkerRun.signal ?? checkerRun.code
                          }）。`;
                    pass = null;
                } else if (checkerRun.code === 3) {
                    checkerVerdict = 'ERR';
                    checkerError = '判题脚本报告 _fail（退出码 3）。';
                    pass = null;
                } else {
                    pass = checkerRun.code === 0;
                }
            }
        }
    }
    if (fileMode && checkerRun) {
        checkerRun.stdout = '';
        checkerRun.stderr = '';
        if (checkerRun.error) checkerRun.error = '判题脚本运行失败。';
    }
    if (fileMode && checkerError) {
        checkerError = builtin
            ? '判题数据无法比较。'
            : checkerRun?.timeOut
              ? '判题脚本运行超时。'
              : '判题脚本运行失败。';
    }
    return {
        ...run,
        pass,
        checkerRun,
        checkerError,
        checkerVerdict,
        runtimeError: didError,
        stderrWarning:
            !ignoreStderr && (run.stderrPresent ?? run.stderr !== ''),
        id: testCase.id,
        expectedOutput: !fileMode && builtin ? expected : undefined,
        checkerId: builtin,
        failureLocation,
    };
};
