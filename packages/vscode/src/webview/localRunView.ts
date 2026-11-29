import type { Case, LocalRunState, ResultCommand, RunResult, TestCase } from '../types';
import { fileCaseView } from './fileCaseView';

export const updateCaseTestcase = (item: Case, testcase: TestCase): Case => {
    if (item.testcase.input !== testcase.input || item.testcase.inputFile !== testcase.inputFile) {
        return fileCaseView({
            ...item,
            testcase,
            lastOutput: item.result?.stdout ?? item.lastOutput,
            lastOutputFile: item.result?.stdoutFile ?? item.lastOutputFile,
            result: null,
            stale: false,
        });
    }
    return fileCaseView({ ...item, testcase });
};

export const applyLocalResult = (
    cases: Case[],
    srcPath: string | undefined,
    state: LocalRunState,
    message: ResultCommand,
    sourceModified = false,
    settingsStale = false,
): Case[] => {
    if (
        state.phase === 'idle' ||
        state.runId !== message.runId ||
        srcPath !== message.problem.srcPath ||
        state.srcPath !== message.problem.srcPath
    )
        return cases;
    const tested = message.problem.tests.find(
        (test) => test.id === message.result.id,
    );
    return cases.map((item) => {
        if (item.id !== message.result.id) return item;
        // An older input's completion must not restore the result just cleared.
        if (tested && (tested.input !== item.testcase.input || tested.inputFile !== item.testcase.inputFile)) return item;
        return {
            ...item,
            result: message.result,
            lastOutput: undefined,
            lastOutputFile: undefined,
            stale: settingsStale,
            sourceModified,
        };
    });
};

export const testcaseStatus = (item: Case, state: LocalRunState): string => {
    if (
        state.phase !== 'idle' &&
        state.caseId === item.id &&
        ['running', 'checking', 'cancelling'].includes(state.phase)
    )
        return 'RUNNING';
    if (state.phase !== 'idle' && state.pendingCaseIds?.includes(item.id))
        return 'WAITING';
    return item.stale ? 'STALE' : localVerdict(item.result) || 'UNTESTED';
};

export const testcaseStatusLabel = (status: string): string =>
    ({
        AC: '通过 AC',
        WA: '答案错误 WA',
        RE: '运行错误 RE',
        TLE: '超时 TLE',
        OLE: '输出超限 OLE',
        UKE: '检查器错误 UKE',
        ERR: '判题失败 ERR',
        Cancelled: '已停止',
        JUDGING: '评测中',
        RUNNING: '运行中',
        WAITING: '等待中',
        STALE: '已修改',
        UNTESTED: '未测试',
    })[status] ?? status;

export const localVerdict = (result: RunResult | null): string => {
    if (!result) return '';
    if (result.cancelled) return 'Cancelled';
    if (result.checkerVerdict === 'ERR') return 'ERR';
    if (result.checkerError) return 'UKE';
    if (result.timeOut) return 'TLE';
    if (result.outputLimitExceeded) return 'OLE';
    if (result.code !== 0 || result.signal !== null || Boolean(result.error)) {
        return 'RE';
    }
    return result.pass ? 'AC' : 'WA';
};

export const runtimeFailureDetails = (result: RunResult | null) => {
    if (!result || localVerdict(result) !== 'RE') return undefined;
    const code = result.code;
    return {
        exitCode:
            code === null
                ? undefined
                : code < 0 || code > 255
                  ? `${code} (0x${(code >>> 0)
                        .toString(16)
                        .toUpperCase()
                        .padStart(8, '0')})`
                  : String(code),
        signal: result.signal,
        description: result.exitDescription,
        error: result.error,
        unknownExit: code === null && !result.signal && !result.error,
    };
};
