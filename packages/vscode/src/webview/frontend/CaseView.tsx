import { Case, OutputViewSettings, RunProfile } from '../../types';
import { useRef, useEffect, useState } from 'react';
import SampleTextarea from './SampleTextarea';
import DataFilePath from './DataFilePath';
import RunActionIcon from './RunActionIcon';

import React from 'react';
import { builtinCheckerIdFromPath } from '../../builtinCheckers';
import { localVerdict, runtimeFailureDetails } from '../localRunView';

interface CustomWindow extends Window {
    translations: Record<string, string>;
}
declare const window: CustomWindow;

const t = (key: string): string => {
    return window.translations[key] || key;
};

export default function CaseView(props: {
    num: number;
    total?: number;
    case: Case;
    rerun: (id: number, input: string, output: string, runProfile: RunProfile) => void;
    updateCase: (id: number, input: string, output: string) => void;
    openFile: (path: string) => void;
    submitButton?: React.ReactNode;
    notify: (text: string) => void;
    doFocus?: boolean;
    forceRunning: boolean;
    forceChecking: boolean;
    forceWaiting?: boolean;
    busy: boolean;
    runProfiles?: OutputViewSettings['runProfiles'];
    runProfile?: RunProfile;
    runActionLocked?: boolean;
    stopDisabled?: boolean;
    outputLayout?: 'sideBySide' | 'stacked';
    customCheckerPath?: string;
    stop: () => void;
}) {
    const { id, result } = props.case;
    const externalChecker =
        Boolean(props.customCheckerPath?.trim()) &&
        !builtinCheckerIdFromPath(props.customCheckerPath);

    const { input, output, inputFile, outputFile } = props.case.testcase;
    const fileMode = props.case.testcase.storage === 'file' || Boolean(inputFile || outputFile);
    const running = props.forceRunning;
    const checking = props.forceChecking;
    const waiting = props.forceWaiting ?? false;
    const inputBox = useRef<HTMLTextAreaElement>(null);
    const caseBox = useRef<HTMLDivElement>(null);
    const [inputCollapsed, setInputCollapsed] = useState(false);

    useEffect(() => {
        caseBox.current?.querySelectorAll('textarea').forEach((field) => {
            field.scrollTop = 0;
            field.scrollLeft = 0;
        });
    }, [id]);

    useEffect(() => {
        if (props.doFocus) {
            if (inputCollapsed) {
                setInputCollapsed(false);
                return;
            }
            inputBox.current?.focus?.();
            inputBox.current?.scrollIntoView({ behavior: 'smooth' });
        }
    }, [props.doFocus, id, inputCollapsed]);

    const handleInputChange = (
        event: React.ChangeEvent<HTMLTextAreaElement>,
    ) => {
        if (fileMode) return;
        props.updateCase(id, event.target.value, output);
    };

    const runProfiles = props.runProfiles ?? [{ id: 1 as const, name: '运行' }];
    const rerun = (profile: RunProfile) => {
        if (props.busy || props.runActionLocked) return;
        props.rerun(id, fileMode ? '' : input, fileMode ? '' : output, profile);
    };

    const copyToClipboard = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            props.notify(t('copiedToClipboard'));
        } catch {
            props.notify(t('copyFailed'));
        }
    };

    const hasOutput = result !== null || props.case.lastOutput !== undefined || props.case.lastOutputFile !== undefined;
    const resultFile = result ? result.stdoutFile : props.case.lastOutputFile;
    const outputFileMode = fileMode || Boolean(resultFile);
    const visibleResultFile = running || checking || waiting ? undefined : resultFile;
    const displayError = result?.error ?? (fileMode ? undefined : result?.checkerError);
    let resultText = outputFileMode ? '' : result?.stdout ?? props.case.lastOutput ?? '';
    const stderror = fileMode ? undefined : result?.stderr;
    if (!hasOutput) {
        resultText = t('runToShowOutput');
    }
    if (running || checking || waiting) {
        resultText = '...';
    }
    const status = props.case.stale ? 'STALE' : localVerdict(result);
    const failure = props.case.stale
        ? undefined
        : runtimeFailureDetails(result);
    const warnStderr = result?.stderrWarning ?? Boolean(result?.stderrPresent || stderror);
    const verdict =
        status === 'AC' && warnStderr
            ? `AC: ${t('Standard error is not empty')}`
            : t(status);
    const caseClassName = 'case' + (running || checking ? ' running' : '');
    const timeText = result?.timeOut ? t('timedOut') : result?.time + ' ms';
    const memoryBytes = result?.peakMemoryBytes;
    const memoryText =
        memoryBytes === undefined
            ? undefined
            : memoryBytes >= 1048576
              ? `${Math.ceil(memoryBytes / 1048576)} MB`
              : `${Math.ceil(memoryBytes / 1024)} KB`;

    return (
        <div
            className={caseClassName}
            ref={caseBox}
            data-stderr-warning={status === 'AC' && Boolean(result?.stderrPresent || stderror) ? 'true' : undefined}
            data-verdict={
                running || checking
                    ? 'RUNNING'
                    : waiting
                      ? 'WAITING'
                      : status || undefined
            }
        >
            <div className="case-metadata">
                <div className="case-heading">
                    <span className="case-number case-title">
                        测试点 {props.num}
                        {props.total ? ` / ${props.total}` : ''}
                    </span>
                    {(running || checking || waiting) && (
                        <span className="running-text">
                            {waiting
                                ? '等待中'
                                : running
                                  ? t('running')
                                  : t('checking')}
                        </span>
                    )}
                    {result &&
                        !props.case.stale &&
                        !running &&
                        !checking &&
                        !waiting && (
                            <>
                                <span className="result-data">
                                    <span className="result-verdict">
                                        {verdict}
                                    </span>
                                </span>
                                <span className="exec-time">{timeText}</span>
                                {memoryText !== undefined && (
                                    <span
                                        className="exec-memory"
                                        title="主进程峰值内存占用"
                                        aria-label={`峰值内存：${memoryText}`}
                                    >
                                        {memoryText}
                                    </span>
                                )}
                            </>
                        )}
                </div>
                <div className="time">
                    <div className="case-run-buttons">
                    {runProfiles.map(({ id: profile, name }) => {
                        const stopping = (running || checking) && profile === (props.runProfile ?? 1);
                        return (
                        <button
                            key={profile}
                            type="button"
                            className={`btn case-run-btn run-profile-${profile}${stopping ? ' btn-orange' : ' btn-green'}`}
                            data-run-profile={profile}
                            disabled={props.runActionLocked || (stopping ? props.stopDisabled : props.busy)}
                            title={stopping ? `停止${name}` : `${name}：运行本测试点`}
                            onClick={() => stopping ? props.stop() : rerun(profile)}
                        >
                            <span className="icon">
                                <RunActionIcon stopping={stopping} />
                            </span>
                            <span className="action-text">{stopping ? t('stop') : name}</span>
                        </button>
                        );
                    })}
                    </div>
                    {props.submitButton}
                </div>
            </div>
            {
                <>
                    <div className="textarea-container input-container">
                        <button
                            type="button"
                            className="field-label input-toggle"
                            aria-expanded={!inputCollapsed}
                            aria-controls={`testcase-input-${id}`}
                            title={inputCollapsed ? '展开输入' : '折叠输入'}
                            onClick={() => setInputCollapsed((previous) => !previous)}
                        >
                            <i className={`codicon codicon-chevron-${inputCollapsed ? 'right' : 'down'}`} aria-hidden="true"></i>
                            {t('inputLabel')}
                        </button>
                        <button
                            type="button"
                            className="clipboard"
                            disabled={fileMode && !inputFile}
                            onClick={() => {
                                copyToClipboard(fileMode ? inputFile ?? '' : input);
                            }}
                            title={t('copy')}
                            aria-label={t('copy')}
                        >
                            <i className="codicon codicon-copy" aria-hidden="true"></i>
                        </button>
                        <div className="input-body" id={`testcase-input-${id}`} hidden={inputCollapsed}>
                            {!inputCollapsed && (
                                fileMode ? (
                                    <DataFilePath
                                        className="selectable input-textarea"
                                        path={inputFile}
                                        placeholder="输入文件未就绪"
                                        ref={inputBox}
                                        autoFocus={props.doFocus}
                                        openFile={props.openFile}
                                    />
                                ) : <SampleTextarea
                                    className="selectable input-textarea"
                                    groups={props.case.testcase.sampleGroups?.input}
                                    onChange={handleInputChange}
                                    value={input}
                                    ref={inputBox}
                                    autoFocus={props.doFocus}
                                />
                            )}
                        </div>
                    </div>
                    <div
                        className={`output-fields ${
                            externalChecker && !fileMode
                                ? 'stacked'
                                : props.outputLayout ?? 'sideBySide'
                        }`}
                    >
                        {(!externalChecker || fileMode) && (
                            <div className="textarea-container expected-output-container">
                                <span className="field-label" title={t('expectedOutputLabel')}>{t('expectedOutputLabel')}</span>
                                <button
                                    type="button"
                                    className="clipboard"
                                    disabled={fileMode && !outputFile}
                                    onClick={() => {
                                        void copyToClipboard(fileMode ? outputFile ?? '' : output);
                                    }}
                                    title={t('copy')}
                                    aria-label={t('copy')}
                                >
                                    <i className="codicon codicon-copy" aria-hidden="true"></i>
                                </button>
                                {fileMode ? (
                                    <DataFilePath
                                        className="expected-textarea"
                                        path={outputFile}
                                        placeholder="标准输出文件未就绪"
                                        openFile={props.openFile}
                                    />
                                ) : <SampleTextarea
                                    className="expected-textarea"
                                    groups={
                                        props.case.testcase.sampleGroups?.output
                                    }
                                    value={output}
                                    onChange={(event) =>
                                        props.updateCase(
                                            id,
                                            input,
                                            event.target.value,
                                        )
                                    }
                                />}
                            </div>
                        )}
                        {hasOutput && (
                            <div className="textarea-container">
                                <span className="field-label" title={t('receivedOutputLabel')}>{t('receivedOutputLabel')}</span>
                                <button
                                    type="button"
                                    className="clipboard"
                                    disabled={outputFileMode && !visibleResultFile}
                                    onClick={() => {
                                        void copyToClipboard(outputFileMode ? visibleResultFile ?? '' : resultText);
                                    }}
                                    title={t('copy')}
                                    aria-label={t('copy')}
                                >
                                    <i className="codicon codicon-copy" aria-hidden="true"></i>
                                </button>
                                {!outputFileMode && !running && !checking && !waiting && (
                                    <div
                                        className="expectedoutput"
                                        onClick={() => {
                                            props.updateCase(
                                                id,
                                                input,
                                                resultText,
                                            );
                                            props.notify(
                                                t('setAsExpectedOutput'),
                                            );
                                        }}
                                        title={t('setAsExpectedOutput')}
                                    >
                                        {t('set')}
                                    </div>
                                )}
                                {outputFileMode ? (
                                    <DataFilePath
                                        className="selectable received-textarea"
                                        path={visibleResultFile}
                                        placeholder={running || checking || waiting ? '处理中…' : '运行输出文件未就绪'}
                                        openFile={props.openFile}
                                    />
                                ) : <SampleTextarea
                                    className="selectable received-textarea"
                                    value={trunctateStdout(
                                        resultText.replace(
                                            /(?:\r\n|\r|\n)$/,
                                            '',
                                        ),
                                    )}
                                    readOnly
                                />}
                            </div>
                        )}
                    </div>
                    {fileMode && status === 'WA' && result?.failureLocation &&
                        !running && !checking && !waiting && (
                            <div className="file-failure-location" role="status">
                                {result.failureLocation}
                            </div>
                        )}
                    {failure && !running && !checking && !waiting && (
                        <div className="runtime-failure-details" role="alert">
                            {failure.description && <div>{failure.description}</div>}
                            {failure.exitCode !== undefined && (
                                <div>
                                    {t('Exit code')}: <code>{failure.exitCode}</code>
                                </div>
                            )}
                            {failure.signal && (
                                <div>
                                    {t('Termination signal')}:{' '}
                                    <code>{failure.signal}</code>
                                </div>
                            )}
                            {failure.error && <div>{failure.error}</div>}
                            {failure.unknownExit && (
                                <div>
                                    {t('Process ended without an exit code or termination signal.')}
                                </div>
                            )}
                        </div>
                    )}
                    {!running && !checking && !waiting && !failure &&
                        displayError && (
                            <div className="runtime-failure-details" role="alert">
                                {displayError}
                            </div>
                        )}
                    {!running &&
                        !checking &&
                        !waiting &&
                        stderror &&
                        stderror.length > 0 && (
                            <div className="textarea-container">
                                <span className="field-label" title={t('standardError')}>{t('standardError')}</span>
                                <SampleTextarea
                                    className="selectable stderror-textarea"
                                    value={trunctateStdout(stderror)}
                                    readOnly
                                />
                            </div>
                        )}
                </>
            }
        </div>
    );
}

const trunctateStdout = (stdout: string): string => {
    if (stdout.length > 100000) {
        stdout = '[Truncated]\n' + stdout.substr(0, 100000);
    }
    return stdout;
};
