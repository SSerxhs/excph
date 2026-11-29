import React, { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
    Problem,
    WebviewToVSEvent,
    TestCase,
    Case,
    VSToWebViewMessage,
    ResultCommand,
    LocalRunState,
    WebViewpersistenceState,
    OutputViewSettings,
    RunProfile,
    ProblemJudgeView,
} from '../../types';
import CaseView from './CaseView';
import RunActionIcon from './RunActionIcon';
import TestcaseNavigator from './TestcaseNavigator';
import { useJudgeHeader } from './useJudgeHeader';
import { applyLocalResult, updateCaseTestcase } from '../localRunView';
import { fileJudgeViews, fileViewMessage } from '../fileCaseView';
import { ImportCases } from './ImportCases';
import {
    identifyProblem,
    submissionStatusCode,
    type SubmissionEvent,
    type SubmissionHistoryItem,
} from '@cph/protocol';
import {
    BUILTIN_CHECKER_IDS,
    builtinCheckerIdFromPath,
    builtinCheckerPath,
    type BuiltinCheckerId,
} from '../../builtinCheckers';
import { reorderById } from '../../utilsPure';
import {
    parseLocalTimeLimitSeconds,
    resolveLocalTimeLimit,
} from '../../localTimeLimit';

let notificationTimeout: NodeJS.Timeout | undefined = undefined;

declare const vscodeApi: {
    postMessage: (message: WebviewToVSEvent) => void;
    getState: () => WebViewpersistenceState | undefined;
    setState: (state: WebViewpersistenceState) => void;
};

interface CustomWindow extends Window {
    remoteMessage: string | null;
    console: Console;
    translations: Record<string, string>;
    pythonCommand: string;
    outputLayout?: 'sideBySide' | 'stacked';
    defaultTimeLimitMs?: number;
    runProfiles?: OutputViewSettings['runProfiles'];
}
declare const window: CustomWindow;

const CHECKER_PRESENTATION: Record<
    BuiltinCheckerId,
    { label: string; description: string }
> = {
    trimcmp: {
        label: 'trimcmp（默认）',
        description: '仅忽略行末空格、Tab 和文末空行。',
    },
    lcmp: {
        label: 'lcmp',
        description: '按行比较 token；同行内连续空白视为相同。',
    },
    wcmp: {
        label: 'wcmp',
        description: '比较全文 token 序列，忽略空格、Tab 和换行布局。',
    },
    ncmp: {
        label: 'ncmp',
        description: '按有符号 64 位整数 token 序列比较。',
    },
    nyesno: {
        label: 'nyesno',
        description: '比较 YES/NO token，不区分大小写。',
    },
    rcmp4: {
        label: 'rcmp4',
        description: '浮点数比较，允许 1e-4 级绝对或相对误差。',
    },
    rcmp6: {
        label: 'rcmp6',
        description: '浮点数比较，允许 1e-6 级绝对或相对误差。',
    },
    rcmp9: {
        label: 'rcmp9',
        description: '浮点数比较，允许 1e-9 级绝对或相对误差。',
    },
};

const t = (key: string): string => {
    return window.translations[key] || key;
};


function Judge(props: {
    problem: Problem;
    updateProblem: (problem: Problem) => void;
    cases: Case[];
    updateCases: React.Dispatch<React.SetStateAction<Case[]>>;
    onlineJudgeEnv: boolean;
    setOnlineJudgeEnv: (value: boolean) => void;
    localRun: LocalRunState;
    outputView: OutputViewSettings;
    codeModified: boolean;
    selectedId?: number;
    selectCase: (id: number | undefined) => void;
}) {
    const problem = props.problem;
    const cases = props.cases;
    const updateProblem = props.updateProblem;
    const updateCases = props.updateCases;
    const onlineJudgeEnv = props.onlineJudgeEnv;
    const configuredRunProfiles = props.outputView.runProfiles ?? [{ id: 1 as const, name: '运行' }];
    const knownRunProfiles = React.useRef(new Map<RunProfile, string>());
    useEffect(() => {
        for (const profile of configuredRunProfiles)
            knownRunProfiles.current.set(profile.id, profile.name);
    }, [configuredRunProfiles]);
    const effectiveTimeLimit = resolveLocalTimeLimit(
        problem.localTimeLimitMs,
        props.outputView.defaultTimeLimitMs,
    );
    const [timeLimitDraft, setTimeLimitDraft] = useState(
        String(effectiveTimeLimit / 1000),
    );
    useEffect(
        () => setTimeLimitDraft(String(effectiveTimeLimit / 1000)),
        [problem.srcPath, effectiveTimeLimit],
    );
    const updateTimeLimit = (value: number | undefined) => {
        if (value === problem.localTimeLimitMs) return;
        const next = { ...problem, localTimeLimitMs: value };
        updateProblem(next);
        vscodeApi.postMessage({ command: 'save', problem: next });
    };

    const casesRef = React.useRef(cases);
    React.useLayoutEffect(() => {
        casesRef.current = cases;
    }, [cases]);

    const [focusLast, setFocusLast] = useState<boolean>(false);
    const selectedId = props.selectedId;
    const setSelectedId = props.selectCase;
    const navigationRunRef = React.useRef<{
        id: string;
        last?: number;
        firstFailure?: number;
    }>();
    const selectedCase =
        cases.find((item) => item.id === selectedId) ?? cases[0];
    useEffect(() => {
        setSelectedId(selectedCase?.id);
    }, [selectedCase?.id]);
    useEffect(() => {
        const navigate = (event: KeyboardEvent) => {
            if (
                event.defaultPrevented ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                !['ArrowLeft', 'ArrowRight'].includes(event.key) ||
                cases.length === 0
            )
                return;
            const target = event.target as HTMLElement | null;
            if (
                target?.closest?.(
                    'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"]',
                )
            )
                return;
            const index = cases.findIndex(
                (item) => item.id === selectedCase?.id,
            );
            const next =
                (index + (event.key === 'ArrowRight' ? 1 : cases.length - 1)) %
                cases.length;
            event.preventDefault();
            setSelectedId(cases[next].id);
            setFocusLast(false);
        };
        window.addEventListener('keydown', navigate);
        return () => window.removeEventListener('keydown', navigate);
    }, [cases, selectedCase?.id]);
    useEffect(() => {
        if (!focusLast) return;
        const timer = window.setTimeout(() => setFocusLast(false), 100);
        return () => window.clearTimeout(timer);
    }, [focusLast]);
    const busy = props.localRun.phase !== 'idle';
    const activeRunId =
        props.localRun.phase === 'idle' ? undefined : props.localRun.runId;
    const [runActionLocked, setRunActionLocked] = useState(false);
    const [runProfile, setRunProfile] = useState<RunProfile>(1);
    const activeRunProfile = props.localRun.phase === 'idle'
        ? runProfile : props.localRun.runProfile ?? runProfile;
    // Keep the active run cancellable when its configuration is disabled.
    const runProfiles = busy && !configuredRunProfiles.some((profile) => profile.id === activeRunProfile)
        ? [...configuredRunProfiles, {
            id: activeRunProfile,
            name: knownRunProfiles.current.get(activeRunProfile) ?? `运行 ${activeRunProfile}`,
        }]
        : configuredRunProfiles;
    useEffect(() => {
        if (props.localRun.phase !== 'idle' && props.localRun.runProfile)
            setRunProfile(props.localRun.runProfile);
    }, [props.localRun]);
    const runActionLockRef = React.useRef(false);
    const runActionTimer = React.useRef<number>();
    const [stopRequestedFor, setStopRequestedFor] = useState<string>();
    const stopRequestedRef = React.useRef<string>();
    const unlockRunAction = React.useCallback(() => {
        window.clearTimeout(runActionTimer.current);
        runActionTimer.current = undefined;
        runActionLockRef.current = false;
        setRunActionLocked(false);
    }, []);
    const lockRunAction = React.useCallback(() => {
        if (runActionLockRef.current) return;
        runActionLockRef.current = true;
        setRunActionLocked(true);
        runActionTimer.current = window.setTimeout(unlockRunAction, 500);
    }, [unlockRunAction]);
    React.useLayoutEffect(() => {
        stopRequestedRef.current = undefined;
        setStopRequestedFor(undefined);
        // Also guard runs started through a shortcut, once per run, not per case.
        if (activeRunId) lockRunAction();
        else unlockRunAction();
    }, [activeRunId, lockRunAction, unlockRunAction]);
    useEffect(() => () => window.clearTimeout(runActionTimer.current), []);
    const localRun =
        props.localRun.phase !== 'idle' &&
        props.localRun.srcPath === problem.srcPath
            ? props.localRun
            : undefined;
    const compiling = localRun?.phase === 'compiling';
    const [compilationFailed, setCompilationFailed] = useState<boolean>(false);
    const [notification, setNotification] = useState<string | null>(null);
    const [submission, setSubmission] = useState<
        SubmissionEvent | SubmissionHistoryItem | null
    >(null);
    const [submissionHistory, setSubmissionHistory] = useState<
        SubmissionHistoryItem[]
    >([]);

    const checkerInputRef = React.useRef<HTMLInputElement>(null);
    const detectedBuiltinChecker = builtinCheckerIdFromPath(
        problem.customCheckerPath,
    );
    const [checkerSelection, setCheckerSelection] = useState<
        BuiltinCheckerId | 'custom'
    >(
        (problem.checkerManuallySelected && !problem.customCheckerPath?.trim()) ||
        (problem.customCheckerPath?.trim() && !detectedBuiltinChecker)
            ? 'custom'
            : detectedBuiltinChecker ?? 'trimcmp',
    );
    const builtinChecker =
        checkerSelection === 'custom' ? undefined : checkerSelection;
    const [checkerMenuOpen, setCheckerMenuOpen] = useState(false);
    const checkerPickerRef = React.useRef<HTMLDivElement>(null);
    const header = useJudgeHeader(checkerPickerRef);
    useEffect(() => {
        if (header.hidden > 0) setCheckerMenuOpen(false);
    }, [header.hidden]);

    useEffect(() => {
        const detected = builtinCheckerIdFromPath(problem.customCheckerPath);
        setCheckerSelection(
            (problem.checkerManuallySelected && !problem.customCheckerPath?.trim()) ||
            (problem.customCheckerPath?.trim() && !detected)
                ? 'custom'
                : detected ?? 'trimcmp',
        );
    }, [problem.srcPath, problem.customCheckerPath, problem.checkerManuallySelected]);

    const numPassed = cases.filter(
        (testCase) => !testCase.stale && testCase.result?.pass === true,
    ).length;
    const total = cases.length;

    const [importPageVisible, setImportPageVisible] = useState(false);
    // Update problem if cases change. The only place where `updateProblem` is
    // allowed to ensure sync.
    useEffect(() => {
        const testCases: TestCase[] = cases.map((c) => c.testcase);
        // Judging changes result metadata; only testcase edits need persistence.
        if (
            testCases.length === problem.tests.length &&
            testCases.every((test, index) => test === problem.tests[index])
        )
            return;
        updateProblem({
            ...problem,
            tests: testCases,
        });
    }, [cases]);

    const sendMessageToVSCode = (message: WebviewToVSEvent) => {
        vscodeApi.postMessage(message);
    };

    useEffect(() => {
        const handleContextMenu = (e: MouseEvent) => {
            const target = e.target as HTMLElement;
            if (target) {
                const tagName = target.tagName;
                if (
                    tagName === 'INPUT' ||
                    tagName === 'TEXTAREA' ||
                    target.closest?.('.case-number')
                ) {
                    return;
                }
                if (
                    typeof target.closest === 'function' &&
                    target.closest('.chevron-btn')
                ) {
                    return;
                }
            }
            e.preventDefault();
        };

        document.addEventListener('contextmenu', handleContextMenu);
        return () => {
            document.removeEventListener('contextmenu', handleContextMenu);
        };
    }, []);

    useEffect(() => {
        const fn = (event: any) => {
            const data: VSToWebViewMessage = fileViewMessage(event.data);
            switch (data.command) {
                case 'remote-message': {
                    window.remoteMessage = data.message;
                    break;
                }

                case 'local-run-state': {
                    // Very short runs can start and finish before React renders busy.
                    if (data.state.phase === 'idle') unlockRunAction();
                    const next = data.state;
                    if (next.phase === 'idle') {
                        const progress = navigationRunRef.current;
                        const target = progress?.firstFailure ?? progress?.last;
                        if (target !== undefined) setSelectedId(target);
                        navigationRunRef.current = undefined;
                    } else if (next.srcPath === problem.srcPath) {
                        if (navigationRunRef.current?.id !== next.runId)
                            navigationRunRef.current = { id: next.runId };
                        if (
                            (next.phase === 'running' ||
                                next.phase === 'checking') &&
                            next.caseId !== undefined &&
                            navigationRunRef.current.firstFailure === undefined
                        )
                            setSelectedId(next.caseId);
                    } else {
                        navigationRunRef.current = undefined;
                    }
                    if (
                        data.state.phase === 'compiling' &&
                        data.state.srcPath === problem.srcPath
                    ) {
                        setCompilationFailed(false);
                    }
                    break;
                }
                case 'run-single-result': {
                    const progress = navigationRunRef.current;
                    if (
                        progress?.id === data.runId &&
                        data.problem.srcPath === problem.srcPath
                    ) {
                        progress.last = data.result.id;
                        if (
                            !data.result.cancelled &&
                            data.result.pass !== true &&
                            progress.firstFailure === undefined
                        ) {
                            progress.firstFailure = data.result.id;
                            setSelectedId(data.result.id);
                        }
                    }
                    break;
                }
                case 'compiling-stop': {
                    if (data.srcPath === problem.srcPath) {
                        setCompilationFailed(!data.success);
                    }
                    break;
                }
                case 'submission-status': {
                    setSubmission(data.event);
                    setSubmissionHistory(data.history);
                    break;
                }
                case 'submission-snapshot': {
                    setSubmissionHistory(data.history);
                    setSubmission(data.history[0] ?? null);
                    break;
                }
            }
        };
        window.addEventListener('message', fn);
        // Importing a new problem remounts Judge. Ask for a fresh snapshot
        // after this listener exists so submission history is restored too.
        vscodeApi.postMessage({ command: 'get-submission-snapshot' });
        return () => {
            window.removeEventListener('message', fn);
        };
    }, []);

    const refreshOnlineJudge = () => {
        let sendEnv = 'false';
        if (onlineJudgeEnv) sendEnv = 'true';
        sendMessageToVSCode({
            command: 'online-judge-env',
            value: sendEnv,
        });
    };

    const rerun = (id: number, input: string, output: string, profile: RunProfile) => {
        if (busy || runActionLockRef.current) return;
        window.dispatchEvent(new Event('resize'));
        refreshOnlineJudge();
        const idx = problem.tests.findIndex((testCase) => testCase.id === id);

        if (idx === -1) {
            return;
        }

        const testcase = problem.tests[idx];
        const fileMode = testcase.storage === 'file' || Boolean(testcase.inputFile || testcase.outputFile);
        testcase.input = fileMode ? '' : input;
        testcase.output = fileMode ? '' : output;

        lockRunAction();
        setRunProfile(profile);
        sendMessageToVSCode({
            command: 'run-single-and-save',
            problem,
            id,
            runProfile: profile,
        });
    };

    // Remove a case.
    const remove = (id: number) => {
        if (selectedCase?.id === id) {
            const index = cases.findIndex((item) => item.id === id);
            setSelectedId(cases[index + 1]?.id ?? cases[index - 1]?.id);
        }
        const newCases = cases.filter((value) => value.id !== id);
        updateCases(newCases);
    };

    const nextCaseId = () => casesRef.current.reduce(
        (nextId, item) => Math.max(nextId, item.id + 1),
        Date.now(),
    );

    // Create a new Case
    const newCase = () => {
        const id = nextCaseId();
        const testCase: TestCase = {
            id,
            input: '',
            output: '',
        };
        const nextCases = [
            ...casesRef.current,
            {
                id,
                result: null,
                testcase: testCase,
            },
        ];
        casesRef.current = nextCases;
        updateCases(nextCases);
        setSelectedId(id);
        setFocusLast(true);
    };

    const stopAll = () => {
        if (
            props.localRun.phase === 'idle' ||
            props.localRun.phase === 'cancelling' ||
            runActionLockRef.current ||
            stopRequestedRef.current === props.localRun.runId
        )
            return;
        stopRequestedRef.current = props.localRun.runId;
        setStopRequestedFor(props.localRun.runId);
        lockRunAction();
        sendMessageToVSCode({
            command: 'cancel-local-run',
            runId: props.localRun.runId,
        });
    };

    // Deletes the .prob file and closes webview
    const deleteTcs = () => {
        sendMessageToVSCode({
            command: 'delete-tcs',
            problem,
        });
    };

    const runAll = (profile: RunProfile = 1) => {
        if (busy || runActionLockRef.current) return;
        window.dispatchEvent(new Event('resize'));
        setRunProfile(profile);
        lockRunAction();
        refreshOnlineJudge();
        sendMessageToVSCode({
            command: 'run-all-and-save',
            problem,
            runProfile: profile,
        });
    };

    const submitCurrent = () => {
        sendMessageToVSCode({
            command: 'submitSolution',
            problem,
        });
    };

    const deleteSubmissionHistory = (jobId: string) => {
        sendMessageToVSCode({
            command: 'deleteSubmissionHistory',
            jobId,
        });
    };
    const getRunningProp = (value: Case) =>
        localRun?.caseId === value.id &&
        (localRun.phase === 'running' || localRun.phase === 'cancelling');
    const getCheckingProp = (value: Case) =>
        localRun?.caseId === value.id && localRun.phase === 'checking';

    const updateCase = (id: number, input: string, output: string) => {
        const newCases: Case[] = casesRef.current.map((testCase) => {
            if (testCase.id === id) {
                if (testCase.testcase.storage === 'file' || testCase.testcase.inputFile || testCase.testcase.outputFile) {
                    return testCase;
                }
                return updateCaseTestcase(testCase, {
                    ...testCase.testcase,
                    id,
                    input,
                    output,
                    sampleGroups: {
                        input:
                            input === testCase.testcase.input
                                ? testCase.testcase.sampleGroups?.input
                                : undefined,
                        output:
                            output === testCase.testcase.output
                                ? testCase.testcase.sampleGroups?.output
                                : undefined,
                    },
                });
            } else {
                return testCase;
            }
        });
        casesRef.current = newCases;
        updateCases(newCases);
    };

    const moveCase = (sourceId: number, targetId: number, after: boolean) => {
        if (busy) return;
        updateCases(reorderById(cases, sourceId, targetId, after));
    };

    const updateCheckerPath = (path: string) => {
        updateProblem({
            ...problem,
            customCheckerPath: path,
            automaticChecker: undefined,
            checkerManuallySelected: true,
        });
    };

    const selectChecker = (value: BuiltinCheckerId | 'custom') => {
        setCheckerSelection(value);
        if (value === 'custom') {
            if (builtinCheckerIdFromPath(problem.customCheckerPath)) {
                updateCheckerPath('');
            }
            setCheckerMenuOpen(true);
            setTimeout(() => checkerInputRef.current?.focus(), 0);
        } else {
            setCheckerMenuOpen(false);
            updateCheckerPath(builtinCheckerPath(value));
        }
    };

    const notify = (text: string) => {
        clearTimeout(notificationTimeout!);
        setNotification(text);
        notificationTimeout = setTimeout(() => {
            setNotification(null);
            notificationTimeout = undefined;
        }, 1000);
    };

    const openCheckerFile = () => {
        const checkerPath = problem.customCheckerPath?.trim();
        if (checkerPath) {
            sendMessageToVSCode({
                command: 'open-file',
                path: checkerPath,
            });
        }
    };

    const renderSubmitButton = () => {
        if (!problem.url.startsWith('http')) {
            return null;
        }
        // The shared protocol is the single source of truth for browser-backed
        // submission support. Keeping a second hostname list here previously
        // hid the submit button for UOJ and every newly added adapter.
        const submissionIdentity = identifyProblem(problem.url);
        if (submissionIdentity && submissionIdentity.oj !== 'luogu') {
            return (
                <button
                    className="btn submit-btn"
                    onClick={submitCurrent}
                    title="提交当前代码"
                    aria-label="提交当前代码"
                >
                    <i className="codicon codicon-cloud-upload" aria-hidden="true"></i>
                </button>
            );
        }

        return null;
    };

    const renderSubmissionStatus = () => {
        const parsedProblem = identifyProblem(problem.url);
        const currentOj = problem.cph?.oj ?? parsedProblem?.oj;
        const currentProblemId =
            problem.cph?.problemId ?? parsedProblem?.problem.id;
        const isCurrentProblemSubmission = (
            item: SubmissionHistoryItem,
        ): boolean =>
            Boolean(
                currentOj &&
                    currentProblemId &&
                    item.oj === currentOj &&
                    item.problem.id === currentProblemId,
            );
        const currentProblemHistory = submissionHistory.filter(
            isCurrentProblemSubmission,
        );
        const liveSubmissionMetadata = submission
            ? submissionHistory.find((item) => item.jobId === submission.jobId)
            : undefined;
        const liveSubmission =
            submission &&
            (!liveSubmissionMetadata ||
                isCurrentProblemSubmission(liveSubmissionMetadata))
                ? submission
                : null;
        const shortStatus = (
            item: SubmissionEvent | SubmissionHistoryItem,
        ): string =>
            submissionStatusCode({
                ...item,
                oj: 'oj' in item ? item.oj : parsedProblem?.oj,
            });
        const tone = (state: SubmissionEvent['state']): string => {
            if (state === 'accepted') return 'accepted';
            if (state === 'rejected' || state === 'failed') return 'rejected';
            if (state === 'needs_user_action') return 'warning';
            if (
                state === 'queued' ||
                state === 'dispatched' ||
                state === 'submitted' ||
                state === 'judging'
            ) {
                return 'judging';
            }
            return 'muted';
        };
        const renderResult = (
            item: SubmissionEvent | SubmissionHistoryItem,
        ) => {
            const itemOj = 'oj' in item ? item.oj : currentOj;
            const terminalResources =
                item.state !== 'judging' && item.state !== 'submitted';
            return (
                <>
                    <strong
                        className={`submission-state ${tone(item.state)}`}
                        data-verdict={shortStatus(item)}
                    >
                        <span
                            className="submission-verdict-badge"
                            title={item.verdict}
                        >
                            {shortStatus(item)}
                        </span>
                    </strong>
                    {terminalResources &&
                        item.score !== undefined &&
                        ` · ${item.score} 分`}
                    {itemOj !== 'pta' &&
                        item.testNumber !== undefined &&
                        item.testTotal !== undefined &&
                        ` · ${item.testNumber}/${item.testTotal}`}
                    {itemOj !== 'pta' &&
                        item.testNumber !== undefined &&
                        item.testTotal === undefined &&
                        ` · 测试点 #${item.testNumber}`}
                    {terminalResources &&
                        item.timeMs !== undefined &&
                        ` · ${item.timeMs} ms`}
                    {terminalResources &&
                        item.memoryBytes !== undefined &&
                        ` · ${Math.round(item.memoryBytes / 1024)} KiB`}
                </>
            );
        };
        const recentSubmissions: Array<
            SubmissionEvent | SubmissionHistoryItem
        > = [
            ...(liveSubmission ? [liveSubmission] : []),
            ...currentProblemHistory.filter(
                (item) => item.jobId !== liveSubmission?.jobId,
            ),
        ].slice(0, 5);
        if (recentSubmissions.length === 0) return null;
        return (
            <div className="submission-panel selectable">
                <div className="submission-panel-title">
                    <strong>提交结果</strong>
                </div>
                <div className="submission-history submission-history-unified">
                    {recentSubmissions.map((item) => (
                        <div
                            className={`submission-history-row ${tone(
                                item.state,
                            )}`}
                            data-verdict={shortStatus(item)}
                            key={item.jobId}
                        >
                            <span className="submission-history-result">
                                {renderResult(item)}
                                {'error' in item && item.error && (
                                    <span className="submission-error submission-error-inline">
                                        {item.error.message}
                                    </span>
                                )}
                            </span>
                            <button
                                type="button"
                                className="submission-history-delete"
                                title="删除这条提交记录"
                                aria-label="删除这条提交记录"
                                onClick={() =>
                                    deleteSubmissionHistory(item.jobId)
                                }
                            >
                                删除
                            </button>
                        </div>
                    ))}
                </div>
            </div>
        );
    };

    const getHref = () => {
        if (problem.local === undefined || problem.local === false) {
            return problem.url;
        } else {
            return undefined;
        }
    };

    const importCases = (newTestcases: { input: string; output: string }[]) => {
        if (busy || runActionLockRef.current) return false;
        let nextId = nextCaseId();
        const generatedCases = newTestcases.map((tc) => {
            const id = nextId++;
            const testCase: TestCase = {
                id,
                input: tc.input,
                output: tc.output,
            };
            return {
                id,
                result: null,
                testcase: testCase,
            };
        });

        const nextCases = [...casesRef.current, ...generatedCases];
        casesRef.current = nextCases;
        updateCases(nextCases);
        if (generatedCases.length) setSelectedId(generatedCases[0].id);
        setFocusLast(true);
        return true;
    };

    const importDataFiles = () => {
        if (busy || runActionLockRef.current) return;
        sendMessageToVSCode({
            command: 'import-testcase-files',
            problem: {
                ...problem,
                tests: casesRef.current.map((item) => item.testcase),
            },
        });
        setImportPageVisible(false);
    };

    const switchProblemLanguage = () => {
        if (busy || runActionLockRef.current) return;
        sendMessageToVSCode({
            command: 'switch-problem-language',
            problem: {
                ...problem,
                tests: casesRef.current.map((item) => item.testcase),
            },
        });
    };

    const submitButton = renderSubmitButton();
    return (
        <div className="ui judge-ui">
            {notification && <div className="notification">{notification}</div>}
            <ImportCases
                t={t}
                notify={notify}
                importPageVisible={importPageVisible}
                setImportPageVisible={setImportPageVisible}
                importCases={importCases}
                importDataFiles={importDataFiles}
                disabled={busy || runActionLocked}
            />
            <section className="judge-overview" aria-label="题目与测试点">
            <div className="problem-toolbar">
                <button
                    type="button"
                    className="btn switch-problem-language"
                    disabled={busy || runActionLocked}
                    onClick={switchProblemLanguage}
                    title="切换本题语言"
                >
                    切换语言
                </button>
                <button
                    type="button"
                    className="btn import-testcases"
                    disabled={busy || runActionLocked}
                    onClick={() => {
                        if (!busy && !runActionLockRef.current)
                            setImportPageVisible(true);
                    }}
                    title={t('importTooltip')}
                >
                    <i className="codicon codicon-folder-opened" aria-hidden="true"></i>{' '}
                    {t('importCasesTitle')}
                </button>
                <button
                    className="btn delete-problem"
                    disabled={busy}
                    onClick={deleteTcs}
                    title="删除本题及全部测试点"
                >
                    <i className="codicon codicon-trash" aria-hidden="true"></i> 删除本题
                </button>
            </div>
            <div className="meta" ref={header.row} data-hidden-controls={header.hidden}>
                <span className="problem-name">
                    <a href={getHref()} title={problem.name}>{problem.name}</a>{' '}
                    <b
                        className="compiling"
                        title={compiling ? t('compiling') : undefined}
                        style={{ display: compiling ? undefined : 'none' }}
                    >
                        <span className="loader"></span>
                    </b>
                    {compilationFailed && (
                        <b className="compilation-error" data-verdict="CE">
                            CE
                        </b>
                    )}
                </span>
                <label
                    className="local-time-limit"
                    ref={header.timeout}
                    data-header-hidden={header.hidden >= 3 ? 'true' : undefined}
                    aria-hidden={header.hidden >= 3 || undefined}
                >
                    本地时限
                    <input
                        type="text"
                        inputMode="decimal"
                        aria-label="本地时限"
                        maxLength={20}
                        value={timeLimitDraft}
                        disabled={busy}
                        onChange={(event) => {
                            setTimeLimitDraft(event.target.value);
                        }}
                        onBlur={() => {
                            if (!timeLimitDraft.trim()) {
                                updateTimeLimit(undefined);
                                setTimeLimitDraft(
                                    String(
                                        resolveLocalTimeLimit(
                                            undefined,
                                            props.outputView.defaultTimeLimitMs,
                                        ) / 1000,
                                    ),
                                );
                            } else {
                                const milliseconds =
                                    parseLocalTimeLimitSeconds(timeLimitDraft);
                                if (milliseconds !== undefined) {
                                    updateTimeLimit(milliseconds);
                                    setTimeLimitDraft(String(milliseconds / 1000));
                                } else
                                    setTimeLimitDraft(
                                        String(effectiveTimeLimit / 1000),
                                    );
                            }
                        }}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                                event.preventDefault();
                                event.currentTarget.blur();
                            }
                        }}
                    />
                    s
                </label>
                <div className="judge-summary">
                    <span
                        className="pass-rate"
                        ref={header.passed}
                        data-header-hidden={header.hidden >= 2 ? 'true' : undefined}
                        aria-hidden={header.hidden >= 2 || undefined}
                        data-verdict={
                            total > 0 && numPassed === total ? 'AC' : undefined
                        }
                    >
                        {numPassed} / {total} {t('passedRate')}{' '}
                    </span>
                    <div
                        className="checker-picker"
                        ref={checkerPickerRef}
                        data-header-hidden={header.hidden >= 1 ? 'true' : undefined}
                        aria-hidden={header.hidden >= 1 || undefined}
                        onBlur={(event) => {
                            if (
                                !event.currentTarget.contains(
                                    event.relatedTarget as Node | null,
                                )
                            ) {
                                setCheckerMenuOpen(false);
                            }
                        }}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                                setCheckerMenuOpen(false);
                            }
                        }}
                    >
                        <button
                            className={`checker-picker-trigger ${
                                checkerMenuOpen ? 'open' : ''
                            }`}
                            type="button"
                            aria-haspopup="listbox"
                            aria-expanded={checkerMenuOpen}
                            aria-label={`判题脚本：${
                                builtinChecker ?? '自定义'
                            }`}
                            title={`判题脚本：${builtinChecker ?? '自定义'}`}
                            onClick={() => setCheckerMenuOpen(!checkerMenuOpen)}
                        >
                            <span className="checker-picker-trigger-text">
                                {builtinChecker ?? '自定义'}
                            </span>
                            <span className="checker-picker-arrow"></span>
                        </button>
                        <div
                            className="checker-picker-popover"
                            hidden={!checkerMenuOpen}
                        >
                            {checkerMenuOpen && (
                                <div
                                    className="checker-picker-menu"
                                    role="listbox"
                                    aria-label="判题脚本"
                                >
                                    {BUILTIN_CHECKER_IDS.map((id) => (
                                        <button
                                            key={id}
                                            type="button"
                                            role="option"
                                            aria-selected={
                                                checkerSelection === id
                                            }
                                            className={`checker-picker-option ${
                                                checkerSelection === id
                                                    ? 'selected'
                                                    : ''
                                            }`}
                                            onClick={() => selectChecker(id)}
                                        >
                                            <span>
                                                <strong>
                                                    {
                                                        CHECKER_PRESENTATION[id]
                                                            .label
                                                    }
                                                </strong>
                                                <small>
                                                    {
                                                        CHECKER_PRESENTATION[id]
                                                            .description
                                                    }
                                                </small>
                                            </span>
                                        </button>
                                    ))}
                                    <div className="checker-picker-separator"></div>
                                    <button
                                        type="button"
                                        role="option"
                                        aria-selected={
                                            checkerSelection === 'custom'
                                        }
                                        className={`checker-picker-option ${
                                            checkerSelection === 'custom'
                                                ? 'selected'
                                                : ''
                                        }`}
                                        onClick={() => selectChecker('custom')}
                                    >
                                        <span>
                                            <strong>
                                                {t('customPythonChecker')}
                                            </strong>
                                            <small>
                                                使用指定的 Python
                                                脚本执行自定义判题。
                                            </small>
                                        </span>
                                    </button>
                                </div>
                            )}
                            {checkerMenuOpen && !builtinChecker && (
                                <div className="checker-path-row">
                                    <input
                                        type="text"
                                        className="selectable checker-path-input"
                                        placeholder={t(
                                            'customCheckerPathPlaceholder',
                                        )}
                                        value={problem.customCheckerPath || ''}
                                        onChange={(e) =>
                                            updateCheckerPath(e.target.value)
                                        }
                                        ref={checkerInputRef}
                                    />
                                    <button
                                        className="checker-open-button"
                                        title="打开判题脚本"
                                        onClick={openCheckerFile}
                                        disabled={
                                            !problem.customCheckerPath?.trim()
                                        }
                                    >
                                        打开
                                    </button>
                                </div>
                            )}
                            {checkerMenuOpen && !builtinChecker && (
                                <details className="checker-help">
                                    <summary>{t('usageInstructions')}</summary>
                                    <div style={{ marginTop: '10px' }}>
                                        <small>
                                            <>
                                                {t('customCheckerDescription')}
                                                <br />
                                                <br />
                                                {t('exitCodes')}
                                                <br />
                                                <br />
                                                {t('invocationFormat')}:
                                                <br />
                                                <code>
                                                    {window.pythonCommand}{' '}
                                                    &lt;script-path&gt;
                                                    &lt;input-file&gt;
                                                    &lt;output-file&gt;
                                                </code>
                                                <ul
                                                    style={{
                                                        margin: '10px 0',
                                                        paddingLeft: '20px',
                                                    }}
                                                >
                                                    <li>
                                                        <b>
                                                            &lt;script-path&gt;
                                                        </b>
                                                        : {t('argScriptPath')}
                                                    </li>
                                                    <li>
                                                        <b>
                                                            &lt;input-file&gt;
                                                        </b>
                                                        : {t('argInputFile')}
                                                    </li>
                                                    <li>
                                                        <b>
                                                            &lt;output-file&gt;
                                                        </b>
                                                        : {t('argOutputFile')}
                                                    </li>
                                                </ul>
                                                {t('expectedBehavior')}
                                                <br />
                                                <textarea
                                                    className="selectable"
                                                    readOnly
                                                    value={`with open(sys.argv[1], "r") as f:
    test_input = f.read()
with open(sys.argv[2], "r") as f:
    code_output = f.read()`}
                                                    style={{
                                                        fontSize: '0.9em',
                                                        height: '95px',
                                                        width: '100%',
                                                        display: 'block',
                                                    }}
                                                />
                                                <br />
                                                <a
                                                    href="https://github.com/SSerxhs/excph/blob/excph/packages/vscode/docs/user-guide.md#custom-checker"
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="btn btn-black"
                                                    style={{
                                                        fontSize: '0.9em',
                                                        display: 'inline-block',
                                                    }}
                                                >
                                                    <i className="codicon codicon-book"></i>{' '}
                                                    {t('documentation')}
                                                </a>
                                            </>
                                        </small>
                                    </div>
                                </details>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {props.codeModified && (
                <div className="code-modified-note" role="status">
                    代码已修改
                </div>
            )}
            <div className="testcase-toolbar">
                <TestcaseNavigator
                    cases={cases}
                    selectedId={selectedCase?.id}
                    select={(id) => {
                        setSelectedId(id);
                        setFocusLast(false);
                    }}
                    localRun={localRun ?? { phase: 'idle' }}
                    busy={busy}
                    moveCase={moveCase}
                    add={newCase}
                />
                {selectedCase && (
                    <button
                        className="btn delete-testcase"
                        disabled={busy}
                        title="删除本测试点"
                        aria-label="删除本测试点"
                        onClick={() => remove(selectedCase.id)}
                    >
                        删除本测试点
                    </button>
                )}
            </div>
            </section>
            <div
                className="results"
                id="testcase-panel"
                role="tabpanel"
                aria-labelledby={
                    selectedCase ? `testcase-tab-${selectedCase.id}` : undefined
                }
            >
                {selectedCase ? (
                    <CaseView
                        notify={notify}
                        num={cases.indexOf(selectedCase) + 1}
                        total={cases.length}
                        case={selectedCase}
                        rerun={rerun}
                        submitButton={submitButton}
                        doFocus={focusLast}
                        forceRunning={getRunningProp(selectedCase)}
                        forceChecking={getCheckingProp(selectedCase)}
                        forceWaiting={Boolean(
                            localRun?.pendingCaseIds?.includes(selectedCase.id),
                        )}
                        updateCase={updateCase}
                        openFile={(path) => sendMessageToVSCode({ command: 'open-file', path })}
                        customCheckerPath={problem.customCheckerPath}
                        stop={stopAll}
                        busy={busy}
                        runProfile={activeRunProfile}
                        runActionLocked={runActionLocked}
                        stopDisabled={props.localRun.phase === 'cancelling' || stopRequestedFor === activeRunId}
                        {...props.outputView}
                        runProfiles={runProfiles}
                    />
                ) : (
                    <div className="testcase-empty">
                        <div className="case-metadata">
                            <span className="case-heading">暂无测试点，点击上方 + 添加。</span>
                            <div className="time">{submitButton}</div>
                        </div>
                    </div>
                )}
            </div>
            <div className="submission-region">
                <div className="action-container">
                    {renderSubmissionStatus()}
                </div>
            </div>
            <div className="actions">
                <div className="run-actions">
                    {runProfiles.map(({ id: profile, name }) => (
                    <div className={`split-btn run-profile-${profile}`} key={profile}>
                        <button
                            className={`btn main-btn${
                                busy && activeRunProfile === profile ? ' btn-orange' : ''
                            }`}
                            data-run-profile={profile}
                            onClick={() => busy ? stopAll() : runAll(profile)}
                            disabled={
                                runActionLocked ||
                                (busy && activeRunProfile !== profile) ||
                                props.localRun.phase === 'cancelling' ||
                                (busy && stopRequestedFor === activeRunId)
                            }
                            title={busy && activeRunProfile === profile ? `停止${name}` : `${name}：运行全部测试点`}
                        >
                            <span className="icon">
                                <RunActionIcon stopping={busy && activeRunProfile === profile} />
                            </span>{' '}
                            <span className="action-text">
                                {busy && activeRunProfile === profile ? t('stop') : name}
                            </span>
                        </button>
                        {profile === 1 && <button
                            className="btn chevron-btn"
                            disabled={busy || runActionLocked}
                            title={t('moreActions')}
                            onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const event = new MouseEvent('contextmenu', {
                                    bubbles: true,
                                    clientX: e.clientX,
                                    clientY: e.clientY,
                                });
                                e.currentTarget.dispatchEvent(event);
                            }}
                            data-vscode-context='{"preventDefaultContextMenuItems": true, "webviewSection": "compile-button"}'
                        >
                            <span className="icon">
                                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                                    <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                                </svg>
                            </span>
                        </button>}
                    </div>
                    ))}
                </div>
            </div>
        </div>
    );
}

const getCasesFromProblem = (problem: Problem | undefined): Case[] => {
    if (problem === undefined) {
        return [];
    }

    return problem.tests.map((testCase) => ({
        id: testCase.id,
        result: null,
        testcase: testCase,
    }));
};

/**
 * A wrapper over the main component Judge.
 * Shows UI to create problem when no problem exists.
 * Otherwise, shows the Judge view.
 */
function App() {
    const [problem, setProblem] = useState<Problem | undefined>(undefined);
    const [judgeViews, setJudgeViews] = useState<Record<string, ProblemJudgeView>>(
        () => fileJudgeViews(vscodeApi.getState()?.judgeViews ?? {}),
    );
    const view = problem ? judgeViews[problem.srcPath] : undefined;
    const cases = view?.cases ?? [];
    const codeModified = cases.some((item) => item.result && item.sourceModified);
    const setCases: React.Dispatch<React.SetStateAction<Case[]>> = (update) => {
        const srcPath = problem?.srcPath;
        if (!srcPath) return;
        setJudgeViews((previous) => {
            const old = previous[srcPath];
            if (!old) return previous;
            const next = typeof update === 'function' ? update(old.cases) : update;
            if (next === old.cases) return previous;
            return { ...previous, [srcPath]: { ...old, cases: next } };
        });
    };
    const selectCase = (selectedId: number | undefined) => {
        const srcPath = problem?.srcPath;
        if (!srcPath) return;
        setJudgeViews((previous) => {
            const old = previous[srcPath];
            if (!old || old.selectedId === selectedId) return previous;
            return { ...previous, [srcPath]: { ...old, selectedId } };
        });
    };
    const [deferSaveTimer, setDeferSaveTimer] = useState<number | null>(null);
    const [, setSaving] = useState<boolean>(false);
    const [showFallback, setShowFallback] = useState<boolean>(false);
    const [onlineJudgeEnv, setOnlineJudgeEnv] = useState<boolean>(false);
    const [localRun, setLocalRun] = useState<LocalRunState>({ phase: 'idle' });
    const [outputView, setOutputView] = useState<OutputViewSettings>({
        outputLayout:
            window.outputLayout === 'stacked' ? 'stacked' : 'sideBySide',
        defaultTimeLimitMs: window.defaultTimeLimitMs,
        runProfiles: window.runProfiles,
    });
    const localRunRef = React.useRef<LocalRunState>({ phase: 'idle' });
    const runSourceModifiedRef = React.useRef(false);
    const runSettingsStaleRef = React.useRef(false);
    const settingsByPathRef = React.useRef<Record<string, string>>({});
    const outputFilesRef = React.useRef(new Set<string>());
    const [pendingOutputFiles, setPendingOutputFiles] = useState<Set<string>>(
        () => new Set(),
    );

    useEffect(() => {
        vscodeApi.setState({
            judgeViews,
        });
        const referenced = new Set<string>();
        for (const item of Object.values(judgeViews)) {
            for (const testcase of item.cases) {
                if (testcase.result?.stdoutFile) referenced.add(testcase.result.stdoutFile);
                if (testcase.lastOutputFile) referenced.add(testcase.lastOutputFile);
            }
        }
        // Rejected results never enter a view, but still own a temporary file.
        const candidates = new Set([...outputFilesRef.current, ...pendingOutputFiles]);
        const discarded = [...candidates].filter((path) => !referenced.has(path));
        outputFilesRef.current = referenced;
        if (discarded.length) {
            vscodeApi.postMessage({ command: 'discard-output-files', paths: discarded });
        }
        if (pendingOutputFiles.size) {
            setPendingOutputFiles((previous) => {
                const remaining = new Set(previous);
                for (const path of pendingOutputFiles) remaining.delete(path);
                return remaining.size === previous.size ? previous : remaining;
            });
        }
    }, [judgeViews, pendingOutputFiles]);

    const effectiveTimeLimit = resolveLocalTimeLimit(
        problem?.localTimeLimitMs,
        outputView.defaultTimeLimitMs,
    );
    useEffect(() => {
        const srcPath = problem?.srcPath;
        if (!srcPath) return;
        const settings = JSON.stringify([
            problem.customCheckerPath, effectiveTimeLimit, onlineJudgeEnv,
        ]);
        const previousSettings =
            settingsByPathRef.current[srcPath] ?? judgeViews[srcPath]?.settings;
        settingsByPathRef.current[srcPath] = settings;
        setJudgeViews((previous) => {
            const old = previous[srcPath];
            if (!old || old.settings === settings) return previous;
            return {
                ...previous,
                [srcPath]: {
                    ...old,
                    settings,
                    cases: old.settings === undefined ? old.cases : old.cases.map((item) =>
                        item.result ? { ...item, stale: true } : item),
                },
            };
        });
        if (
            previousSettings !== undefined && previousSettings !== settings &&
            localRunRef.current.phase !== 'idle' && localRunRef.current.srcPath === srcPath
        )
            runSettingsStaleRef.current = true;
    }, [problem?.srcPath, problem?.customCheckerPath, effectiveTimeLimit, onlineJudgeEnv]);

    // Save the problem
    const save = () => {
        setSaving(true);
        if (problem !== undefined) {
            vscodeApi.postMessage({
                command: 'save',
                problem,
            });
        }
        setTimeout(() => {
            setSaving(false);
        }, 500);
    };

    const handleRunSingleResult = (data: ResultCommand) => {
        const srcPath = data.problem.srcPath;
        const currentRun = localRunRef.current;
        const sourceModified = runSourceModifiedRef.current;
        const settingsStale = runSettingsStaleRef.current;
        setJudgeViews((previous) => {
            const old = previous[srcPath];
            if (!old) return previous;
            const next = applyLocalResult(
                old.cases,
                srcPath,
                currentRun,
                data,
                sourceModified,
                settingsStale,
            );
            if (next === old.cases) return previous;
            return { ...previous, [srcPath]: { ...old, cases: next } };
        });
        const outputFile = data.result.stdoutFile;
        if (typeof outputFile === 'string' && outputFile) {
            // State makes the ownership check run even when no view accepts it.
            setPendingOutputFiles((previous) => new Set([...previous, outputFile]));
        }
    };

    // Save problem if it changes.
    useEffect(() => {
        if (deferSaveTimer !== null) {
            clearTimeout(deferSaveTimer);
        }
        const timeOutId = window.setTimeout(() => {
            setDeferSaveTimer(null);
            save();
        }, 500);
        setDeferSaveTimer(timeOutId);
    }, [problem]);

    useEffect(() => {
        const fn = (event: any) => {
            const data: VSToWebViewMessage = fileViewMessage(event.data);
            switch (data.command) {
                case 'new-problem': {
                    if (data.problem === undefined) {
                        setShowFallback(true);
                    }

                    setProblem(data.problem);
                    const incomingProblem = data.problem;
                    if (incomingProblem) {
                        setJudgeViews((previous) => {
                            const old = previous[incomingProblem.srcPath];
                            const incoming = getCasesFromProblem(incomingProblem);
                            return {
                                ...previous,
                                [incomingProblem.srcPath]: {
                                    ...old,
                                    cases: incoming.map((item) => {
                                        const cached = old?.cases.find((test) => test.id === item.id);
                                        return cached ? updateCaseTestcase(cached, item.testcase) : item;
                                    }),
                                },
                            };
                        });
                    }
                    setOnlineJudgeEnv((previous) => data.onlineJudgeEnv ?? previous);
                    break;
                }
                case 'output-view-settings': {
                    setOutputView((previous) => ({
                        ...previous,
                        ...data.settings,
                    }));
                    break;
                }
                case 'run-single-result': {
                    handleRunSingleResult(data);
                    break;
                }
                case 'local-run-state': {
                    if (
                        data.state.phase !== 'idle' &&
                        (localRunRef.current.phase === 'idle' ||
                            localRunRef.current.runId !== data.state.runId)
                    ) {
                        runSourceModifiedRef.current = false;
                        runSettingsStaleRef.current = false;
                    }
                    localRunRef.current = data.state;
                    setLocalRun(data.state);
                    break;
                }
                case 'source-changed': {
                    if (
                        localRunRef.current.phase !== 'idle' &&
                        localRunRef.current.srcPath === data.srcPath
                    )
                        runSourceModifiedRef.current = true;
                    setJudgeViews((previous) => {
                        const old = previous[data.srcPath];
                        if (!old || !old.cases.some((item) => item.result && !item.sourceModified))
                            return previous;
                        return {
                            ...previous,
                            [data.srcPath]: {
                                ...old,
                                cases: old.cases.map((item) =>
                                    item.result ? { ...item, sourceModified: true } : item),
                            },
                        };
                    });
                    break;
                }
                case 'update-online-judge-env': {
                    setOnlineJudgeEnv(data.value);
                    break;
                }
            }
        };
        window.addEventListener('message', fn);
        vscodeApi.postMessage({ command: 'get-local-run-state' });
        return () => {
            window.removeEventListener('message', fn);
        };
    }, []);

    const createProblem = () => {
        vscodeApi.postMessage({
            command: 'create-local-problem',
        });
    };

    if (problem === undefined && showFallback) {
        return (
            <>
                <div className={`ui p10 fallback`}>
                    <div className="text-center">
                        <p>{t('noProblemAssociated')}</p>
                        <br />
                        <div className="btn btn-block" onClick={createProblem}>
                            <span className="icon">
                                <i className="codicon codicon-add"></i>
                            </span>{' '}
                            {t('createProblem')}
                        </div>
                    </div>
                </div>
            </>
        );
    } else if (problem !== undefined) {
        return (
            <Judge
                key={problem.srcPath}
                problem={problem}
                updateProblem={setProblem}
                cases={cases}
                updateCases={setCases}
                codeModified={codeModified}
                selectedId={view?.selectedId}
                selectCase={selectCase}
                onlineJudgeEnv={onlineJudgeEnv}
                setOnlineJudgeEnv={setOnlineJudgeEnv}
                localRun={localRun}
                outputView={outputView}
            />
        );
    } else {
        return (
            <>
                <div className="text-center">{t('loading')}</div>
            </>
        );
    }
}

const root = createRoot(document.getElementById('app')!);
root.render(<App />);
