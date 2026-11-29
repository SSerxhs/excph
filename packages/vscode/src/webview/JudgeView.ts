import * as vscode from 'vscode';
import {
    cancelCurrentLocalTest,
    cancelLocalRun,
    getLocalRunState,
    saveAndRunLocalTests,
} from '../localJudging';
import { getProblem, hasCurrentProblemRevision, saveProblem } from '../parser';
import { VSToWebViewMessage, WebviewToVSEvent } from '../types';
import { deleteProblemFile, getProblemForDocument } from '../utils';
import runAllAndSave from './processRunAll';
import runTestCases from '../runTestCases';
import {
    getDefaultOnlineJudge,
    getOutputViewSettings,
    updatePreference,
    getPythonCommand,
} from '../preferences';
import { setOnlineJudgeEnv, onlineJudgeEnv } from '../compiler';
import { translations } from './translations';
import { serializeForInlineScript } from '../utilsPure';
import { getSubmissionManager } from '../submission';
import { effectivePythonCommand } from '../platform/runtime';
import { readRunProfiles, setRunProfileSource } from '../runProfiles';
import { importTestcases } from '../importTestcases';
import { deleteRunOutputFile } from '../utils/runOutputFiles';
import { fileViewMessage } from './fileCaseView';
import { switchProblemLanguage } from '../problemLanguage';

class JudgeViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'cph.judgeView';

    private _view?: vscode.WebviewView;

    private messageBuffer: VSToWebViewMessage[] = [];

    public isViewUninitialized() {
        return this._view === undefined;
    }

    constructor(private readonly _extensionUri: vscode.Uri) {}

    public resolveWebviewView(webviewView: vscode.WebviewView) {
        this._view = webviewView;

        webviewView.webview.options = {
            // Allow scripts in the webview
            enableScripts: true,
            localResourceRoots: [this._extensionUri],
        };

        webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

        webviewView.webview.onDidReceiveMessage(
            async (message: WebviewToVSEvent) => {
                // A save already in transit may arrive after an import commits.
                // Reject the old snapshot before any event can write or delete.
                if ('problem' in message && !hasCurrentProblemRevision(message.problem)) {
                    this.extensionToJudgeViewMessage({
                        command: 'new-problem',
                        problem: getProblem(message.problem.srcPath) ?? undefined,
                        onlineJudgeEnv,
                    });
                    return;
                }
                switch (message.command) {
                    case 'switch-problem-language': {
                        try {
                            await switchProblemLanguage(message.problem);
                        } catch (error) {
                            vscode.window.showErrorMessage(
                                error instanceof Error ? error.message : '切换语言失败。',
                            );
                        }
                        break;
                    }
                    case 'discard-output-files': {
                        if (Array.isArray(message.paths)) {
                            for (const file of message.paths) {
                                if (typeof file === 'string') deleteRunOutputFile(file);
                            }
                        }
                        break;
                    }
                    case 'import-testcase-files': {
                        await importTestcases(message.problem);
                        break;
                    }
                    case 'run-single-and-save': {
                        const problem = message.problem;
                        const id = message.id;
                        const profile = message.runProfile ?? readRunProfiles(problem.srcPath)[0].id;
                        if (!readRunProfiles(problem.srcPath).some((run) => run.id === profile)) break;
                        await saveAndRunLocalTests(problem, id, profile);
                        break;
                    }

                    case 'run-all-and-save': {
                        const problem = message.problem;
                        const profile = message.runProfile ?? readRunProfiles(problem.srcPath)[0].id;
                        if (!readRunProfiles(problem.srcPath).some((run) => run.id === profile)) break;
                        await runAllAndSave(problem, undefined, profile);
                        break;
                    }

                    case 'save': {
                        saveProblem(message.problem.srcPath, message.problem);
                        break;
                    }

                    case 'kill-running': {
                        cancelCurrentLocalTest();
                        break;
                    }
                    case 'cancel-local-run': {
                        const active = getLocalRunState();
                        if (
                            active.phase !== 'idle' &&
                            active.runId === message.runId
                        )
                            cancelLocalRun();
                        break;
                    }
                    case 'get-local-run-state': {
                        this.extensionToJudgeViewMessage({
                            command: 'local-run-state',
                            state: getLocalRunState(),
                        });
                        this.extensionToJudgeViewMessage({
                            command: 'output-view-settings',
                            settings: getOutputViewSettings(),
                        });
                        break;
                    }

                    case 'delete-tcs': {
                        if (getLocalRunState().phase !== 'idle') {
                            vscode.window.showInformationMessage(
                                '请先停止运行，再删除测试点。',
                            );
                            break;
                        }
                        this.extensionToJudgeViewMessage({
                            command: 'new-problem',
                            problem: undefined,
                            onlineJudgeEnv: getDefaultOnlineJudge(),
                        });
                        await deleteProblemFile(message.problem.srcPath);
                        break;
                    }

                    case 'submitCf': {
                        const submitted =
                            await vscode.commands.executeCommand<boolean>(
                                'cph.submitAction',
                            );
                        if (!submitted) {
                            this.extensionToJudgeViewMessage({
                                command: 'submit-finished',
                            });
                        }
                        break;
                    }
                    case 'submitSolution': {
                        const submitted =
                            await vscode.commands.executeCommand<boolean>(
                                'cph.submitAction',
                                message.problem.srcPath,
                            );
                        if (!submitted) {
                            this.extensionToJudgeViewMessage({
                                command: 'submit-finished',
                            });
                        }
                        break;
                    }
                    case 'parseTask': {
                        vscode.commands.executeCommand('cph.parseTask');
                        break;
                    }
                    case 'cancelSubmission': {
                        getSubmissionManager()?.cancel(message.jobId);
                        break;
                    }
                    case 'deleteSubmissionHistory': {
                        await getSubmissionManager()?.deleteHistory(
                            message.jobId,
                        );
                        break;
                    }
                    case 'submitKattis': {
                        vscode.commands.executeCommand(
                            'cph.submitAction',
                            message.problem.srcPath,
                        );
                        break;
                    }

                    case 'online-judge-env': {
                        switch (message.value) {
                            case 'true': {
                                setOnlineJudgeEnv(true);
                                break;
                            }
                            case 'false': {
                                setOnlineJudgeEnv(false);
                                break;
                            }
                            case 'default': {
                                const val = getDefaultOnlineJudge();
                                setOnlineJudgeEnv(val);
                                this.extensionToJudgeViewMessage({
                                    command: 'update-online-judge-env',
                                    value: val,
                                });
                                break;
                            }
                        }
                        break;
                    }

                    case 'get-initial-problem': {
                        this.getInitialProblem();
                        break;
                    }

                    case 'get-submission-snapshot': {
                        await getSubmissionManager()?.publishSnapshot();
                        break;
                    }

                    case 'set-output-layout': {
                        if (
                            message.value !== 'sideBySide' &&
                            message.value !== 'stacked'
                        ) {
                            void vscode.window.showErrorMessage(
                                '输出布局无效。',
                            );
                            break;
                        }
                        try {
                            await updatePreference(
                                'general.outputLayout',
                                message.value,
                                vscode.ConfigurationTarget.Global,
                            );
                        } catch (error) {
                            void vscode.window.showErrorMessage(
                                `无法保存输出布局： ${String(error)}`,
                            );
                        }
                        break;
                    }

                    case 'create-local-problem': {
                        runTestCases();
                        break;
                    }

                    case 'url': {
                        vscode.env.openExternal(vscode.Uri.parse(message.url));
                        break;
                    }

                    case 'open-settings': {
                        vscode.commands.executeCommand('cph.openSettings');
                        break;
                    }

                    case 'open-file': {
                        try {
                            const doc = await vscode.workspace.openTextDocument(
                                message.path,
                            );
                            await vscode.window.showTextDocument(
                                doc,
                                vscode.ViewColumn.One,
                            );
                        } catch (err: any) {
                            globalThis.logger.error('Failed to open file', err);
                            vscode.window.showErrorMessage(
                                `无法打开文件：${err.message}`,
                            );
                        }
                        break;
                    }

                    default: {
                        globalThis.logger.error(
                            'Unknown event received from webview',
                        );
                    }
                }
            },
        );
    }

    private getInitialProblem() {
        const doc = vscode.window.activeTextEditor?.document;
        this.extensionToJudgeViewMessage({
            command: 'new-problem',
            problem: getProblemForDocument(doc),
            onlineJudgeEnv: onlineJudgeEnv,
        });

        // also load any messages from before that were lost.
        this.messageBuffer.forEach((message) => {
            this._view?.webview.postMessage(message);
        });

        this.messageBuffer = [];
        this.extensionToJudgeViewMessage({
            command: 'output-view-settings',
            settings: getOutputViewSettings(),
        });
        void getSubmissionManager()?.publishSnapshot();

        return;
    }

    public problemPath: string | undefined;

    public async focus() {
        if (!this._view) {
            await vscode.commands.executeCommand('cph.judgeView.focus');
        } else {
            this._view.show?.(true);
        }
    }

    private focusIfNeeded = (message: VSToWebViewMessage) => {

        switch (message.command) {
            case 'waiting-for-submit':
            case 'compiling-start':
            case 'run-all': {
                this.focus();
            }
        }

        if (
            message.command === 'new-problem' &&
            message.problem !== undefined
        ) {
            this.focus();
        }
    };

    /** Posts a message to the webview. */
    public extensionToJudgeViewMessage = async (
        message: VSToWebViewMessage,
    ) => {
        message = fileViewMessage(message);
        if (message.command === 'new-problem') {
            message.onlineJudgeEnv = message.onlineJudgeEnv ?? onlineJudgeEnv;
            this.problemPath = message.problem?.srcPath;
            setRunProfileSource(this.problemPath);
            void this.extensionToJudgeViewMessage({ command: 'output-view-settings', settings: getOutputViewSettings(this.problemPath) });
        }
        this.focusIfNeeded(message);
        if (this._view) {
            // Always focus on the view whenever a command is posted. Meh.
            // this._view.show?.(true); // `show` is not implemented in 1.49 but is for 1.50 insiders
            this._view.webview.postMessage(message);
            if (message.command === 'new-problem') {
                if (message.problem === undefined) {
                    this.problemPath = undefined;
                } else {
                    this.problemPath = message.problem.srcPath;
                }
            }
        } else {
            if (message.command !== 'new-problem') {
                const previous =
                    this.messageBuffer[this.messageBuffer.length - 1];
                if (
                    message.command === 'source-changed' &&
                    previous?.command === 'source-changed' &&
                    previous.srcPath === message.srcPath
                )
                    return;
                this.messageBuffer.push(message);
            } else {
                this.messageBuffer = [];
            }
        }
    };

    private _getHtmlForWebview(webview: vscode.Webview) {
        const styleUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'app.css'),
        );

        const codiconsUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'dist', 'codicon.css'),
        );

        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(
                this._extensionUri,
                'dist',
                'frontend.module.js',
            ),
        );

        const remoteMessage = globalThis.remoteMessage
            ? globalThis.remoteMessage.trim()
            : ' ';

        const translation = translations['zh-cn'];

        const pythonCommand = effectivePythonCommand(getPythonCommand());

        const initialState = serializeForInlineScript({
            remoteMessage,
            ...getOutputViewSettings(),
            translations: translation,
            pythonCommand,
        });

        const html = `
            <!DOCTYPE html>
            <html>
                <head>
                    <link rel="stylesheet" href="${styleUri}" />
                    <link rel="stylesheet" href="${codiconsUri}" />
                    <meta charset="UTF-8" />
                </head>
                <body>
                    <div id="app">
                        界面加载失败，请重载 VS Code 窗口；仍有问题时可
                        <a href="https://github.com/SSerxhs/excph/issues"
                            >在 GitHub 反馈</a
                        >。
                    </div>
                    <script>
                        // Since the react script takes time to load, the problem is sent to the webview before it has even loaded.
                        // So, for the initial request, ask for it again.
                        window.vscodeApi = acquireVsCodeApi();
                        Object.assign(window, ${initialState});

                        document.addEventListener(
                            'DOMContentLoaded',
                            (event) => {
                                vscodeApi.postMessage({
                                    command: 'get-initial-problem',
                                });
                                vscodeApi.postMessage({
                                    command: 'online-judge-env',
                                    value: 'default',
                                });
                            },
                        );
                    </script>
                    <script src="${scriptUri}"></script>
                </body>
            </html>
        `;

        return html;
    }
}

export default JudgeViewProvider;
