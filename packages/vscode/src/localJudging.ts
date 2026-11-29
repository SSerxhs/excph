import * as vscode from 'vscode';
import {
    compileFile,
    createCompilation,
    Compilation,
    onlineJudgeEnv,
} from './compiler';
import {
    LocalRun,
    LocalRunController,
    RunBusyError,
    RunCancelledError,
} from './localRunController';
import { getJudgeViewProvider } from './extension';
import { getProblem, saveProblem } from './parser';
import { judgeTestCase } from './webview/processRunSingle';
import type { LocalRunState, Problem, RunResult, RunProfile } from './types';
import { ocShow, ocWrite } from './utils';
import localize from './i18n';
import { showAutomaticCheckerNotice } from './automaticChecker';

const controller = new LocalRunController();
let state: LocalRunState = { phase: 'idle' };
export const getLocalRunState = (): LocalRunState => state;

const publish = (next: LocalRunState) => {
    state = next;
    getJudgeViewProvider().extensionToJudgeViewMessage({
        command: 'local-run-state',
        state,
    });
};

export const cancelLocalRun = () => {
    if (state.phase !== 'idle') publish({ ...state, phase: 'cancelling' });
    controller.cancel();
};

/** Stops only the active testcase; compilation still cancels the whole run. */
export const cancelCurrentLocalTest = () => {
    if (
        state.phase === 'running' ||
        state.phase === 'checking' ||
        state.phase === 'cancelling'
    ) {
        publish({ ...state, phase: 'cancelling' });
        controller.interruptCurrent();
        return;
    }
    cancelLocalRun();
};

const withCompilation = async <T>(
    srcPath: string,
    task: (program: Compilation, run: LocalRun) => Promise<T>,
    keepBinary = false,
    prepare?: () => void,
    pendingCaseIds?: number[],
    runProfile: RunProfile = 1,
): Promise<T | undefined> => {
    try {
        return await controller.run(srcPath, async (run) => {
            let program: Compilation | undefined;
            let retain = false;
            publish({
                phase: 'compiling',
                runProfile,
                runId: run.id,
                srcPath,
                pendingCaseIds,
            });
            try {
                prepare?.();
                const document =
                    await vscode.workspace.openTextDocument(srcPath);
                run.checkCancelled();
                if (!(await document.save())) {
                    throw new Error(`无法保存源码：${srcPath}。`);
                }
                run.checkCancelled();
                program = createCompilation(srcPath, runProfile);
                const success = await compileFile(program, run);
                getJudgeViewProvider().extensionToJudgeViewMessage({
                    command: 'compiling-stop',
                    success,
                    runId: run.id,
                    srcPath,
                });
                if (!success) return undefined;
                run.checkCancelled();
                const result = await task(program, run);
                retain = keepBinary && !run.cancelled;
                return result;
            } finally {
                try {
                    if (!retain) program?.dispose();
                } finally {
                    publish({ phase: 'idle' });
                }
            }
        });
    } catch (error) {
        if (error instanceof RunCancelledError) return undefined;
        if (error instanceof RunBusyError) {
            vscode.window.showInformationMessage(
                localize(
                    'cph.localRun.busy',
                    '已有任务正在运行，请先停止。',
                ),
            );
            return undefined;
        }
        globalThis.logger.error('Local run failed', error);
        vscode.window.showErrorMessage(
            localize(
                'cph.localRun.failed',
                '本地运行失败：{0}',
                String(error),
            ),
        );
        return undefined;
    }
};

export const compileWithoutRunning = (srcPath: string) =>
    withCompilation(
        srcPath,
        async (program) => {
            ocWrite(`Compiled output: ${program.binPath}\n`);
            ocShow();
            return program.binPath;
        },
        true,
    );

export const runLocalTests = (
    problem: Problem,
    testcaseId?: number,
    runProfile: RunProfile = 1,
): Promise<RunResult[] | undefined> => {
    // Freeze testcase/checker inputs before the first asynchronous boundary.
    const snapshot = {
        ...problem,
        tests: problem.tests.map((test) => ({ ...test })),
    };
    const tests =
        testcaseId === undefined
            ? snapshot.tests
            : snapshot.tests.filter((test) => test.id === testcaseId);
    return withCompilation(
        snapshot.srcPath,
        async (program, run) => {
            const results: RunResult[] = [];
            for (const [index, test] of tests.entries()) {
                const pendingCaseIds = tests
                    .slice(index + 1)
                    .map((item) => item.id);
                run.checkCancelled();
                publish({
                    phase: 'running',
                    runProfile,
                    runId: run.id,
                    srcPath: snapshot.srcPath,
                    caseId: test.id,
                    pendingCaseIds,
                });
                const result = await judgeTestCase(
                    program,
                    snapshot,
                    test,
                    run,
                    () => {
                        publish({
                            phase: 'checking',
                            runProfile,
                            runId: run.id,
                            srcPath: snapshot.srcPath,
                            caseId: test.id,
                            pendingCaseIds,
                        });
                    },
                );
                results.push(result);
                getJudgeViewProvider().extensionToJudgeViewMessage({
                    command: 'run-single-result',
                    runId: run.id,
                    problem: snapshot,
                    result,
                });
                if (run.cancelled) break;
            }
            return results;
        },
        false,
        () => {
            if (tests.length === 0) throw new Error('没有可运行的测试点。');
            saveProblem(snapshot.srcPath, snapshot);
            const saved = getProblem(snapshot.srcPath);
            if (!saved) throw new Error('无法读取已保存的测试点。');
            let pathsChanged = false;
            for (const test of snapshot.tests) {
                const persisted = saved.tests.find((item) => item.id === test.id);
                if (!persisted) throw new Error('无法读取已保存的测试点。');
                pathsChanged ||=
                    test.input !== persisted.input ||
                    test.output !== persisted.output ||
                    test.inputFile !== persisted.inputFile ||
                    test.outputFile !== persisted.outputFile;
                Object.assign(test, persisted);
            }
            if (pathsChanged) {
                getJudgeViewProvider().extensionToJudgeViewMessage({
                    command: 'new-problem',
                    problem: snapshot,
                    onlineJudgeEnv,
                });
            }
            showAutomaticCheckerNotice(snapshot);
        },
        tests.map((test) => test.id),
        runProfile,
    );
};

export const saveAndRunLocalTests = runLocalTests;
