import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CaseView from '../webview/frontend/CaseView';
import {
    applyLocalResult,
    localVerdict,
    runtimeFailureDetails,
    testcaseStatus,
    testcaseStatusLabel,
    updateCaseTestcase,
} from '../webview/localRunView';
import type {
    Case,
    LocalRunState,
    Problem,
    ResultCommand,
    RunResult,
} from '../types';

const result: RunResult = {
    id: 1,
    pass: true,
    stdout: 'ok',
    stderr: '',
    code: 0,
    signal: null,
    time: 1,
    timeOut: false,
};
const problem: Problem = {
    name: 'local',
    url: '',
    srcPath: 'a.cpp',
    group: '',
    interactive: false,
    memoryLimit: 256,
    timeLimit: 1000,
    tests: [],
};
const cases: Case[] = [
    { id: 1, result: null, testcase: { id: 1, input: '', output: 'ok' } },
];
const message: ResultCommand = {
    command: 'run-single-result',
    runId: 'current',
    problem,
    result,
};
const active: LocalRunState = {
    phase: 'running',
    runId: 'current',
    srcPath: 'a.cpp',
    caseId: 1,
};

describe('Run-scoped webview results', () => {
    test('converting an inline result to file storage drops old bodies while retaining its output path', () => {
        const oldBody = 'old actual contents '.repeat(5000);
        const fileTestcase = {
            id: 1, input: '', output: '', storage: 'file' as const,
            inputFile: '/cache/1.in', outputFile: '/cache/1.out',
        };
        const converted = updateCaseTestcase({
            id: 1,
            testcase: { id: 1, input: 'old inline input', output: 'old expected' },
            result: { ...result, stdout: oldBody, stdoutFile: '/runs/previous.out' },
            lastOutput: oldBody,
        }, fileTestcase);
        expect(converted.testcase).toEqual(fileTestcase);
        expect(converted.result).toBeNull();
        expect(converted.lastOutput).toBeUndefined();
        expect(converted.lastOutputFile).toBe('/runs/previous.out');
        expect(JSON.stringify(converted)).not.toContain('old actual contents');
        expect(JSON.stringify(converted)).not.toContain('old inline input');
        expect(JSON.stringify(converted)).not.toContain('old expected');
    });

    test('refreshing an unchanged file testcase also clears any cached inline diagnostics', () => {
        const testcase = {
            id: 1, input: '', output: '', storage: 'file' as const,
            inputFile: '/cache/1.in', outputFile: '/cache/1.out',
        };
        const refreshed = updateCaseTestcase({
            id: 1, testcase,
            result: { ...result, stdout: 'old actual', stderr: 'old stderr', expectedOutput: 'old expected' },
            lastOutput: 'old actual',
        }, testcase);
        expect(refreshed.result).toMatchObject({ pass: true, stdout: '', stderr: '', stderrPresent: true });
        expect(refreshed.result?.expectedOutput).toBeUndefined();
        expect(refreshed.lastOutput).toBeUndefined();
        expect(JSON.stringify(refreshed)).not.toMatch(/old actual|old stderr|old expected/);
    });

    test('late results cannot restore a cleared input result; source edits preserve verdicts', () => {
        const testedMessage = {
            ...message,
            problem: { ...problem, tests: [cases[0].testcase] },
        };
        const edited = [
            {
                ...cases[0],
                testcase: { ...cases[0].testcase, input: 'changed' },
            },
        ];
        expect(
            applyLocalResult(edited, 'a.cpp', active, testedMessage)[0],
        ).toBe(edited[0]);
        expect(
            applyLocalResult(cases, 'a.cpp', active, testedMessage, true)[0]
                .sourceModified,
        ).toBe(true);
        const sourceEdited = applyLocalResult(cases, 'a.cpp', active, testedMessage, true)[0];
        expect(testcaseStatus(sourceEdited, { phase: 'idle' })).toBe('AC');
        const rerun = applyLocalResult(
            [{ ...cases[0], stale: true }],
            'a.cpp',
            active,
            testedMessage,
        )[0];
        expect(rerun.stale).toBe(false);
        expect(testcaseStatus(rerun, { phase: 'idle' })).toBe('AC');
        expect(
            testcaseStatus({ ...rerun, stale: true }, { phase: 'idle' }),
        ).toBe('STALE');
        expect(testcaseStatus(rerun, active)).toBe('RUNNING');
    });

    test('editing input clears the judgement and retains raw output through subsequent edits', () => {
        const original = { ...cases[0], result: { ...result, stdout: 'old output\n\n' } };
        const edited = updateCaseTestcase(original, { ...original.testcase, input: 'new input' });
        expect(edited.result).toBeNull();
        expect(edited.lastOutput).toBe('old output\n\n');
        expect(testcaseStatus(edited, { phase: 'idle' })).toBe('UNTESTED');
        expect(updateCaseTestcase(edited, { ...edited.testcase, input: 'another input' }).lastOutput)
            .toBe('old output\n\n');
        const late = applyLocalResult([edited], 'a.cpp', active, {
            ...message,
            problem: { ...problem, tests: [original.testcase] },
        })[0];
        expect(late).toBe(edited);
    });

    test('editing expected output leaves the entire run result and state unchanged', () => {
        const original = { ...cases[0], result, sourceModified: true };
        const edited = updateCaseTestcase(original, { ...original.testcase, output: 'new expected' });
        expect(edited.result).toBe(result);
        expect(edited.stale).toBe(original.stale);
        expect(edited.sourceModified).toBe(true);
        expect(testcaseStatus(edited, { phase: 'idle' })).toBe('AC');
        const completed = applyLocalResult([edited], 'a.cpp', active, {
            ...message,
            problem: { ...problem, tests: [original.testcase] },
        })[0];
        expect(completed.result).toBe(result);
        expect(completed.testcase.output).toBe('new expected');
        expect(completed.stale).toBe(false);
        expect(completed.sourceModified).toBe(false);
    });

    test('switching input files clears verdicts, preserves output paths and rejects old completions', () => {
        const original: Case = {
            id: 1,
            testcase: { id: 1, input: '', output: '', storage: 'file', inputFile: '/cache/first.in', outputFile: '/cache/first.out' },
            result: { ...result, stdout: '', stdoutFile: '/runs/first.out' },
        };
        const edited = updateCaseTestcase(original, { ...original.testcase, inputFile: '/cache/second.in' });
        expect(edited.result).toBeNull();
        expect(edited.lastOutputFile).toBe('/runs/first.out');
        expect(testcaseStatus(edited, { phase: 'idle' })).toBe('UNTESTED');
        const twice = updateCaseTestcase(edited, { ...edited.testcase, inputFile: '/cache/third.in' });
        expect(twice.lastOutputFile).toBe('/runs/first.out');
        const late = { ...message, problem: { ...problem, tests: [original.testcase] } };
        expect(applyLocalResult([twice], 'a.cpp', active, late)[0]).toBe(twice);
        const nextResult = { ...result, stdout: '', stdoutFile: '/runs/next.out' };
        const completed = applyLocalResult([twice], 'a.cpp', active, {
            ...message,
            problem: { ...problem, tests: [twice.testcase] },
            result: nextResult,
        })[0];
        expect(completed.result).toBe(nextResult);
        expect(completed.lastOutputFile).toBeUndefined();
        expect(completed.lastOutput).toBeUndefined();
    });

    test('settings changes during a run still mark its result as stale', () => {
        const completed = applyLocalResult(cases, 'a.cpp', active, message, false, true)[0];
        expect(testcaseStatus(completed, { phase: 'idle' })).toBe('STALE');
        expect(completed.sourceModified).toBe(false);
    });
    test('queued points override previous results only for the requested batch', () => {
        const item = { ...cases[0], result };
        expect(
            testcaseStatus(item, { ...active, caseId: 2, pendingCaseIds: [1] }),
        ).toBe('WAITING');
        expect(
            testcaseStatus(item, { ...active, caseId: 2, pendingCaseIds: [] }),
        ).toBe('AC');
        expect(testcaseStatus(item, { phase: 'idle' })).toBe('AC');
        expect(testcaseStatusLabel('RUNNING')).toBe('运行中');
        expect(testcaseStatusLabel('WAITING')).toBe('等待中');
    });
    test('applies only this run and problem, even if testcase IDs collide', () => {
        expect(
            applyLocalResult(cases, 'a.cpp', active, message)[0].result,
        ).toBe(result);
        expect(applyLocalResult(cases, 'b.cpp', active, message)).toBe(cases);
        expect(
            applyLocalResult(cases, 'a.cpp', active, {
                ...message,
                runId: 'old',
            }),
        ).toBe(cases);
        expect(
            applyLocalResult(cases, 'a.cpp', { phase: 'idle' }, message),
        ).toBe(cases);
    });

    test('checker _fail has an ERR label and cancellation still takes precedence', () => {
        const failed: RunResult = {
            ...result,
            pass: null,
            checkerVerdict: 'ERR',
            checkerError: '预期数据无效',
        };
        expect(localVerdict(failed)).toBe('ERR');
        expect(
            testcaseStatus({ ...cases[0], result: failed }, { phase: 'idle' }),
        ).toBe('ERR');
        expect(testcaseStatusLabel('ERR')).toBe('判题失败 ERR');
        expect(runtimeFailureDetails(failed)).toBeUndefined();
        expect(localVerdict({ ...failed, cancelled: true })).toBe('Cancelled');
    });

    test.each([
        [{ cancelled: true, pass: null }, 'Cancelled'],
        [{ checkerError: 'timeout', pass: null }, 'UKE'],
        [{ timeOut: true, pass: false }, 'TLE'],
        [
            {
                outputLimitExceeded: true,
                pass: false,
                error: 'output too large',
            },
            'OLE',
        ],
        [{ error: 'stdin failed', pass: false }, 'RE'],
        [{ runtimeError: false, stderr: 'ignored', pass: false }, 'WA'],
        [{ pass: true }, 'AC'],
        [{ pass: true, stderr: 'debug' }, 'AC'],
        [{ pass: false, stderr: 'debug' }, 'WA'],
        [{ pass: false, code: 42, stdout: '', stderr: '' }, 'RE'],
        [{ pass: false, code: null, signal: 'SIGSEGV' }, 'RE'],
    ])(
        'keeps execution, cancellation and checker outcomes separate (%s)',
        (change, verdict) => {
            expect(localVerdict({ ...result, ...change })).toBe(verdict);
        },
    );

    test.each([
        [42, '42'],
        [3221225477, '3221225477 (0xC0000005)'],
        [-1073741571, '-1073741571 (0xC00000FD)'],
    ])(
        'preserves exit status %s without guessing the cause',
        (code, expected) => {
            expect(
                runtimeFailureDetails({ ...result, pass: false, code })
                    ?.exitCode,
            ).toBe(expected);
        },
    );

    test.each([
        { cancelled: true, code: 1 },
        { timeOut: true, code: null, signal: 'SIGTERM' },
        { checkerError: 'timeout', code: 0 },
        { runtimeError: false, code: 0, stderr: 'ignored' },
    ])('does not invent RE details for %j', (change) => {
        expect(
            runtimeFailureDetails({ ...result, pass: false, ...change }),
        ).toBeUndefined();
    });
});

describe('CaseView controlled lifecycle', () => {
    const props = {
        num: 1,
        case: cases[0],
        rerun: jest.fn(),
        updateCase: jest.fn(),
        openFile: jest.fn(),
        remove: jest.fn(),
        notify: jest.fn(),
        stop: jest.fn(),
        forceRunning: false,
        forceChecking: false,
        busy: false,
    };
    beforeAll(() => {
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: { translations: {}, addEventListener: jest.fn() },
        });
    });
    afterAll(() => {
        Reflect.deleteProperty(globalThis, 'window');
    });

    test('busy state disables conflicting run/delete buttons', () => {
        const html = renderToStaticMarkup(<CaseView {...props} busy />);
        expect(html).toContain('disabled=""');
        expect(html).not.toContain('data-run-action="stop"');
    });

    test('file cases show only read-only paths and keep verdicts without checker diagnostics', () => {
        const fileCase: Case = {
            id: 1,
            testcase: {
                id: 1, storage: 'file', input: 'hidden input', output: 'hidden expected',
                inputFile: '/cache/sample.in', outputFile: '/cache/sample.out',
            },
            result: { ...result, stdout: 'hidden actual', stdoutFile: '/runs/actual.out', pass: false,
                stderr: 'hidden stderr', failureLocation: '第 12 行不同。' },
        };
        const html = renderToStaticMarkup(<CaseView {...props} case={fileCase} />);
        expect(html).toContain('data-verdict="WA"');
        expect(html).toContain('/cache/sample.in</textarea>');
        expect(html).toContain('/cache/sample.out</textarea>');
        expect(html).toContain('/runs/actual.out</textarea>');
        expect(html.match(/readonly=""/g)).toHaveLength(3);
        expect(html.match(/aria-label="打开文件"/g)).toHaveLength(3);
        expect(html).not.toContain('hidden input');
        expect(html).not.toContain('hidden expected');
        expect(html).not.toContain('hidden actual');
        expect(html).not.toContain('hidden stderr');
        expect(html).toContain('第 12 行不同。');
        expect(html).not.toContain('class="expectedoutput"');
        expect(html).not.toContain('data-sample-groups');
        const checkerFailed = renderToStaticMarkup(<CaseView
            {...props}
            customCheckerPath="checker.py"
            case={{ ...fileCase, result: { ...fileCase.result!, pass: null, checkerVerdict: 'ERR', checkerError: 'hidden comparison diagnostic' } }}
        />);
        expect(checkerFailed).toContain('data-verdict="ERR"');
        expect(checkerFailed).toContain('expected-textarea');
        expect(checkerFailed).not.toContain('hidden comparison diagnostic');
        expect(checkerFailed).not.toContain('role="alert"');
    });

    test('file cases never fall back to contents when paths are unavailable, including prior results', () => {
        const fileCase: Case = {
            id: 1,
            testcase: { id: 1, storage: 'file', input: 'secret input', output: 'secret expected' },
            result: { ...result, stdout: 'secret actual' },
        };
        const missing = renderToStaticMarkup(<CaseView {...props} case={fileCase} />);
        expect(missing).not.toContain('secret');
        expect(missing.match(/class="data-file-open"[^>]*disabled=""/g)).toHaveLength(3);
        expect(missing).toContain('运行输出文件未就绪');
        const prior = renderToStaticMarkup(<CaseView {...props} case={{ ...fileCase, result: null, lastOutput: 'secret old output', lastOutputFile: '/runs/old.out' }} />);
        expect(prior).toContain('/runs/old.out</textarea>');
        expect(prior).not.toContain('secret');
        expect(prior).not.toContain('result-verdict');
        const waiting = renderToStaticMarkup(<CaseView {...props} forceWaiting case={{ ...fileCase, result: { ...result, stdoutFile: '/runs/old.out' } }} />);
        expect(waiting).not.toContain('/runs/old.out');
        expect(waiting).toContain('处理中…');
        const launchError = renderToStaticMarkup(<CaseView {...props} case={{ ...fileCase, result: { ...result, code: 42, error: '进程启动失败', stderr: '进程诊断' } }} />);
        expect(launchError).toContain('进程启动失败');
        expect(launchError).not.toContain('进程诊断');
    });

    test('single-case runs show the configured names and default to one run', () => {
        const single = renderToStaticMarkup(<CaseView {...props} />);
        expect(single.match(/class="btn case-run-btn/g)).toHaveLength(1);
        expect(single).toContain('title="运行：运行本测试点"');
        const named = renderToStaticMarkup(
            <CaseView
                {...props}
                runProfiles={[{ id: 1, name: '调试' }, { id: 2, name: '优化' }]}
                runProfile={2}
                forceRunning
                busy
            />,
        );
        expect(named.match(/class="btn case-run-btn/g)).toHaveLength(2);
        expect(named).toContain('title="调试：运行本测试点"');
        expect(named).toContain('title="停止优化"');
        expect(named).toMatch(/data-run-profile="1" disabled=""/);
        expect(named).not.toMatch(/data-run-profile="2" disabled=""/);
        expect(renderToStaticMarkup(
            <CaseView {...props} forceRunning busy stopDisabled />,
        )).toMatch(/data-run-profile="1" disabled=""/);
    });

    test('running then idle is driven by the parent, with no per-case event subscription', () => {
        const running = renderToStaticMarkup(
            <CaseView {...props} forceRunning busy />,
        );
        const idle = renderToStaticMarkup(<CaseView {...props} />);
        expect(running).toContain('data-run-action="stop"');
        expect(idle).not.toContain('data-run-action="stop"');
        expect(idle).toContain('data-run-action="run"');
        expect(window.addEventListener).not.toHaveBeenCalled();
    });

    test('memory is shown as MB/KB badges without a prefix, and waiting hides old diagnostics', () => {
        const measured = {
            ...cases[0],
            result: { ...result, peakMemoryBytes: 32 * 1048576 + 1 },
        };
        expect(
            renderToStaticMarkup(<CaseView {...props} case={measured} />),
        ).toContain('>33 MB</span>');
        expect(
            renderToStaticMarkup(
                <CaseView
                    {...props}
                    case={{
                        ...cases[0],
                        result: { ...result, peakMemoryBytes: 524288 },
                    }}
                />,
            ),
        ).toContain('>512 KB</span>');
        expect(
            renderToStaticMarkup(
                <CaseView {...props} case={{ ...cases[0], result }} />,
            ),
        ).not.toContain('exec-memory');
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                forceWaiting
                busy
                case={{
                    ...measured,
                    result: {
                        ...measured.result,
                        code: 42,
                        stderr: 'old stderr',
                        checkerError: 'old checker',
                    },
                }}
            />,
        );
        expect(html).toContain('data-verdict="WAITING"');
        expect(html).toContain('等待中');
        expect(html).not.toContain('exec-memory');
        expect(html).not.toContain('old stderr');
        expect(html).not.toContain('old checker');
        expect(html).not.toContain('role="alert"');
    });

    test('checker timeout has its own visible label instead of contestant RE', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: {
                        ...result,
                        pass: null,
                        checkerError: 'Checker timed out.',
                    },
                }}
            />,
        );
        expect(html).toContain('data-verdict="UKE"');
        expect(html).not.toContain('data-verdict="RE"');
    });

    test('invalid reference displays ERR and its diagnostic', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: {
                        ...result,
                        pass: null,
                        checkerVerdict: 'ERR',
                        checkerError: '预期数据无效',
                    },
                }}
            />,
        );
        expect(html).toContain('data-verdict="ERR"');
        expect(html).toContain('role="alert"');
        expect(html).toContain('预期数据无效');
        expect(html.indexOf('role="alert"')).toBeGreaterThan(html.indexOf('received-textarea'));
        expect(html).not.toContain('data-verdict="WA"');
        expect(html).not.toContain('data-verdict="RE"');
    });

    test('an empty nonzero-exit result has explicit RE and exit-code feedback', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: {
                        ...result,
                        pass: false,
                        code: 42,
                        stdout: '',
                        stderr: '',
                    },
                }}
            />,
        );
        expect(html).toContain('data-verdict="RE"');
        expect(html).toContain('role="alert"');
        expect(html).toContain('Exit code: <code>42</code>');
        expect(html.indexOf('runtime-failure-details')).toBeGreaterThan(html.indexOf('received-textarea'));
    });

    test('a terminating signal does not replace the program output', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: {
                        ...result,
                        pass: false,
                        code: null,
                        signal: 'SIGSEGV',
                        stdout: 'before-crash\n',
                        stderr: 'stack trace',
                    },
                }}
            />,
        );
        expect(html).toContain('Termination signal: <code>SIGSEGV</code>');
        expect(html).toContain('before-crash</textarea>');
        expect(html).toContain('stack trace</textarea>');
        expect(html).not.toContain('SIGSEGV</textarea>');
    });

    test('a Windows crash shows its description and preserves the original code', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: {
                        ...result,
                        pass: false,
                        code: 3221225477,
                        exitDescription: '内存访问冲突（访问了无效或无权限的地址）',
                    },
                }}
            />,
        );
        expect(html).toContain('内存访问冲突');
        expect(html).toContain('3221225477 (0xC0000005)');
    });

    test('cleared judgement keeps the last output visible without stale execution details', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{ ...cases[0], result: null, lastOutput: 'last output\n' }}
            />,
        );
        expect(html).toContain('last output</textarea>');
        expect(html).toContain('received-textarea');
        expect(html).not.toContain('exec-time');
        expect(html).not.toContain('runtime-failure-details');
        expect(html).not.toContain('result-verdict');
    });

    test('the selected testcase keeps diagnostics and output visible', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: { ...result, pass: false, code: 42 },
                }}
            />,
        );
        expect(html).toContain('data-verdict="RE"');
        expect(html).toContain('Exit code: <code>42</code>');
        expect(html).toContain('received-textarea');
        expect(html).not.toContain('toggle-minimize');
    });

    test.each([{ forceRunning: true }, { forceChecking: true }])(
        'hides the previous RE while a new run is active (%j)',
        (phase) => {
            const html = renderToStaticMarkup(
                <CaseView
                    {...props}
                    {...phase}
                    busy
                    case={{
                        ...cases[0],
                        result: { ...result, pass: false, code: 42 },
                    }}
                />,
            );
            expect(html).not.toContain('data-verdict="RE"');
            expect(html).not.toContain('Exit code');
        },
    );

    test('AC with stderr has an informational title and no RE details', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: {
                        ...result,
                        pass: true,
                        runtimeError: false,
                        stderr: 'diagnostic',
                    },
                }}
            />,
        );
        expect(html).toContain('AC: Standard error is not empty');
        expect(html).toContain('data-verdict="AC"');
        expect(html).toContain('data-stderr-warning="true"');
        expect(html).not.toContain('Exit code');
        expect(html).not.toContain('data-verdict="RE"');
    });

    test('ignoring stderr hides only the AC note', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: {
                        ...result,
                        stderr: 'debug',
                        stderrWarning: false,
                    },
                }}
            />,
        );
        expect(html).toContain('data-verdict="AC"');
        expect(html).toContain('data-stderr-warning="true"');
        expect(html).not.toContain('Standard error is not empty');
    });

    test('an AC result with empty stderr keeps the ordinary green state', () => {
        const html = renderToStaticMarkup(
            <CaseView {...props} case={{ ...cases[0], result: { ...result, stderr: '' } }} />,
        );
        expect(html).toContain('data-verdict="AC"');
        expect(html).not.toContain('data-stderr-warning');
    });

    test('shows launch errors without requiring stderr from the process', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    result: {
                        ...result,
                        pass: false,
                        code: null,
                        stdout: '',
                        error: 'spawn missing ENOENT',
                    },
                }}
            />,
        );
        expect(html).toContain('data-verdict="RE"');
        expect(html).toContain('spawn missing ENOENT');
        expect(html).not.toContain('Exit code');
    });

    test('keeps the original fields and typography in side-by-side layout', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                case={{
                    ...cases[0],
                    testcase: { id: 1, input: '', output: '1 2' },
                    result: {
                        ...result,
                        pass: false,
                        stdout: '1  3',
                        checkerId: 'wcmp',
                        expectedOutput: '1 2',
                    },
                }}
            />,
        );
        expect(html).toContain('output-fields sideBySide');
        expect(html).toContain('expected-textarea');
        expect(html).toContain('received-textarea');
        expect(html).not.toContain('<mark');
        expect(html).not.toContain('highlighted-output');
        expect(html).not.toContain('outputDifference');
        expect(html).not.toContain('line-through');
        expect(html.match(/<textarea/g)).toHaveLength(3);
    });

    test('stacked mode and hiding highlights preserve editable output fields', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                outputLayout="stacked"
                case={{
                    ...cases[0],
                    testcase: { id: 1, input: '', output: '1 2' },
                    result: {
                        ...result,
                        pass: false,
                        stdout: '1 3',
                        checkerId: 'wcmp',
                        expectedOutput: '1 2',
                    },
                }}
            />,
        );
        expect(html).toContain('output-fields stacked');
        expect(html).not.toContain('<mark');
        expect(html).toContain('1 2</textarea>');
        expect(html).toContain('1 3</textarea>');
    });

    test('external checkers have no expected field or inferred highlighting', () => {
        const html = renderToStaticMarkup(
            <CaseView
                {...props}
                customCheckerPath="checker.py"
                case={{
                    ...cases[0],
                    result: { ...result, pass: false },
                }}
            />,
        );
        expect(html).not.toContain('expected-textarea');
        expect(html).not.toContain('<mark');
        expect(html).toContain('received-textarea');
    });
});
