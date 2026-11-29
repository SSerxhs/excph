import { initializeDiagnosticLogger } from './diagnosticLogger';
initializeDiagnosticLogger();

import * as vscode from 'vscode';
import { setupCompanionServer } from './companion';
import runTestCases from './runTestCases';
import {
    editorChanged,
    editorClosed,
    checkLaunchWebview,
} from './webview/editorChange';
import {
    addContest,
    cancelSubmission,
    openSubmission,
    parseTask,
    setSubmissionManager,
    submitSolution,
} from './submission';
import JudgeViewProvider from './webview/JudgeView';
import {
    getDefaultOnlineJudge,
    migrateLegacyPreferences,
    getOutputViewSettings,
} from './preferences';
import localize from './i18n';
import { setOnlineJudgeEnv } from './compiler';
import { cancelLocalRun, compileWithoutRunning } from './localJudging';
import { checkUnsupported } from './utils';
import { extractLogs } from './diagnostics';
import { LanguageSettingsPanel } from './LanguageSettingsPanel';
import { importTestcases } from './importTestcases';
import { disposeRunOutputFiles } from './utils/runOutputFiles';
import {
    configureShortcuts,
    dispatchShortcut,
    isShortcutManaged,
    isShortcutCaptureActive,
    setShortcutCapture,
    syncManagedShortcutContexts,
} from './shortcuts';

let judgeViewProvider: JudgeViewProvider;

export const getJudgeViewProvider = () => {
    return judgeViewProvider;
};

const registerCommands = (context: vscode.ExtensionContext) => {
    const disposable = vscode.commands.registerCommand(
        'cph.runTestCases',
        () => {
            if (isShortcutCaptureActive() || isShortcutManaged('cph.runTestCases')) return;
            return runTestCases();
        },
    );

    const disposable2 = vscode.commands.registerCommand(
        'extension.runCodeforcesTestcases',
        () => {
            if (isShortcutCaptureActive() || isShortcutManaged('cph.runTestCases')) return;
            return runTestCases();
        },
    );

    const disposable3 = vscode.commands.registerCommand(
        'cph.submitToCodeForces',
        () => {
            if (isShortcutCaptureActive() || isShortcutManaged('cph.submitSolution')) return;
            submitSolution();
        },
    );
    const disposable4 = vscode.commands.registerCommand(
        'cph.submitToKattis',
        () => {
            if (isShortcutCaptureActive() || isShortcutManaged('cph.submitSolution')) return;
            submitSolution();
        },
    );

    const disposable5 = vscode.commands.registerCommand(
        'cph.compileWithoutRunning',
        async () => {
            const editor = vscode.window.activeTextEditor;
            if (editor === undefined) {
                checkUnsupported('');
                return;
            }
            const srcPath = editor.document.fileName;
            if (checkUnsupported(srcPath)) {
                return;
            }
            await compileWithoutRunning(srcPath);
        },
    );
    const submissionCommands = [
        vscode.commands.registerCommand('cph.submitSolution', () => {
            if (isShortcutCaptureActive() || isShortcutManaged('cph.submitSolution')) return;
            return submitSolution();
        }),
        vscode.commands.registerCommand('cph.runAction', () => {
            if (isShortcutCaptureActive()) return;
            return runTestCases();
        }),
        vscode.commands.registerCommand('cph.runAction2', () => {
            if (isShortcutCaptureActive()) return;
            return runTestCases(2);
        }),
        vscode.commands.registerCommand('cph.runProfileAction', (index: unknown) => {
            if (isShortcutCaptureActive() || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 1) return;
            return runTestCases(index);
        }),
        vscode.commands.registerCommand('cph.submitAction', (sourcePath?: unknown) => {
            if (isShortcutCaptureActive()) return;
            return submitSolution(typeof sourcePath === 'string' ? sourcePath : undefined);
        }),
        vscode.commands.registerCommand('cph.dispatchShortcut', dispatchShortcut),
        vscode.commands.registerCommand('cph.parseTask', parseTask),
        vscode.commands.registerCommand('cph.addContest', addContest),
        vscode.commands.registerCommand('cph.addCodeforcesContest', addContest),
        vscode.commands.registerCommand('cph.importTestcases', importTestcases),
        vscode.commands.registerCommand('cph.openSubmission', openSubmission),
        vscode.commands.registerCommand(
            'cph.cancelSubmission',
            cancelSubmission,
        ),
        vscode.commands.registerCommand('cph.extractLogs', () =>
            extractLogs(context),
        ),
        vscode.commands.registerCommand('cph.configureLanguages', () =>
            LanguageSettingsPanel.show(context, 'languages'),
        ),
        vscode.commands.registerCommand('cph.openSettings', () =>
            LanguageSettingsPanel.show(context),
        ),
        vscode.commands.registerCommand(
            'cph.configureShortcuts',
            (command?: string) => configureShortcuts(
                () => LanguageSettingsPanel.show(context, 'local'), command,
            ),
        ),
    ];

    judgeViewProvider = new JudgeViewProvider(context.extensionUri);

    const webviewView = vscode.window.registerWebviewViewProvider(
        JudgeViewProvider.viewType,
        judgeViewProvider,
        {
            webviewOptions: {
                retainContextWhenHidden: true,
            },
        },
    );

    context.subscriptions.push(webviewView);
    context.subscriptions.push(disposable);
    context.subscriptions.push(disposable2);
    context.subscriptions.push(disposable3);
    context.subscriptions.push(disposable4);
    context.subscriptions.push(disposable5);
    context.subscriptions.push(...submissionCommands);
    context.subscriptions.push({ dispose: cancelLocalRun });
    context.subscriptions.push({ dispose: disposeRunOutputFiles });
    context.subscriptions.push({ dispose: () => {
        void setShortcutCapture(false).catch((error) =>
            globalThis.logger.error('Could not release shortcut capture', error),
        );
    } });
};

// This method is called when the extension is activated
export async function activate(context: vscode.ExtensionContext) {
    globalThis.context = context;
    await migrateLegacyPreferences();
    await syncManagedShortcutContexts().catch((error) => {
        // Command handlers also inspect the saved configuration directly. Keep
        // the rest of the extension usable if the workbench rejects setContext.
        globalThis.logger.error('Could not initialize managed shortcut contexts', error);
        void vscode.window.showErrorMessage('快捷键状态初始化失败，请重新加载窗口。');
    });

    const statusBarItem = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Left,
        1000,
    );
    statusBarItem.text = localize(
        'cph.extension.statusBarText',
        '$(run-all) 运行测试用例',
    );
    statusBarItem.tooltip = localize(
        'cph.extension.statusBarTooltip',
        'exCPH：运行全部测试用例，未关联题目时创建本地题目。',
    );
    statusBarItem.show();
    statusBarItem.command = 'cph.runAction';

    registerCommands(context);
    const companion = setupCompanionServer(context);
    if (companion) setSubmissionManager(companion.submissionManager);
    checkLaunchWebview();

    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (
                event.contentChanges.length &&
                event.document.uri.scheme === 'file'
            ) {
                getJudgeViewProvider().extensionToJudgeViewMessage({
                    command: 'source-changed',
                    srcPath: event.document.fileName,
                });
            }
        }),
    );

    vscode.workspace.onDidCloseTextDocument((e) => {
        editorClosed(e);
    });

    vscode.window.onDidChangeActiveTextEditor((e) => {
        editorChanged(e);
    });

    vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('excph.shortcuts') || e.affectsConfiguration('excph.run')) {
            void syncManagedShortcutContexts().catch((error) => {
                globalThis.logger.error('Could not update managed shortcut contexts', error);
                void vscode.window.showErrorMessage('快捷键状态更新失败，请重新加载窗口。');
            });
        }
        if (
            e.affectsConfiguration('excph.general.outputLayout') ||
            e.affectsConfiguration('excph.general.timeOut') ||
            e.affectsConfiguration('excph.run')
        ) {
            getJudgeViewProvider().extensionToJudgeViewMessage({
                command: 'output-view-settings',
                settings: getOutputViewSettings(),
            });
        }
        if (e.affectsConfiguration('excph.general.defaultOnlineJudge')) {
            const newValue = getDefaultOnlineJudge();
            setOnlineJudgeEnv(newValue);
            getJudgeViewProvider().extensionToJudgeViewMessage({
                command: 'update-online-judge-env',
                value: newValue,
            });
        }
    });

    vscode.window.onDidChangeVisibleTextEditors((editors) => {
        if (editors.length === 0) {
            getJudgeViewProvider().extensionToJudgeViewMessage({
                command: 'new-problem',
                problem: undefined,
            });
        }
    });

    return;
}
