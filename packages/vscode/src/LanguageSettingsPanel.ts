import * as vscode from 'vscode';
import crypto from 'crypto';
import {
    getLanguageProfiles,
    saveLanguageProfiles,
    type StoredLanguageProfile,
} from './languageSettingsStore';
import { enabledLanguagesFirst } from './languageSettingsOrder';
import { maxLanguageRunCount, setRunProfileSource } from './runProfiles';
import { getJudgeViewProvider } from './extension';
import { getOutputViewSettings } from './preferences';
import {
    readSettingsCatalog,
    validateSetting,
    type SettingDefinition,
    type SettingsScope,
    type SettingsSnapshot,
    type SettingValue,
} from './settings/SettingsCatalog';
import { settingsHtml } from './settings/SettingsPage';
import {
    isShortcutCaptureActive,
    isShortcutCommand,
    readShortcuts,
    saveShortcut,
    setShortcutCapture,
    shortcutCodes,
} from './shortcuts';
import {
    composeFileName,
    fileNameExamples,
    fileNameSettings,
    problemIndexCaseSettings,
    resolveProblemIndexCase,
    type FileNameSite,
} from './fileName';

const languages = [
    ['cpp', 'C++'],
    ['python', 'Python'],
    ['rust', 'Rust'],
    ['c', 'C'],
    ['js', 'JavaScript'],
    ['java', 'Java'],
    ['ruby', 'Ruby'],
    ['csharp', 'C#'],
    ['go', 'Go'],
    ['haskell', 'Haskell'],
] as const;
const actions = new Set([
    'cph.extractLogs',
]);
type SettingsContext = Pick<
    vscode.ExtensionContext,
    'extensionUri' | 'globalState' | 'subscriptions'
>;

/** Kept under its original class/command name for compatibility. */
export class LanguageSettingsPanel {
    private static current: LanguageSettingsPanel | undefined;
    private readonly definitions: SettingDefinition[];
    private readonly disposables: vscode.Disposable[] = [];
    private scope: SettingsScope = 'user';
    private queue: Promise<void> = Promise.resolve();
    private disposed = false;
    private initialSection?: string;

    public static show(context: SettingsContext, section?: string): void {
        if (this.current) {
            this.current.panel.reveal();
            if (section) this.current.post({ type: 'select-section', section });
            this.current.enqueue({ type: 'refresh' });
            return;
        }
        const panel = vscode.window.createWebviewPanel(
            'cph.languageSettings',
            'exCPH 设置',
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true },
        );
        try {
            this.current = new LanguageSettingsPanel(panel, context, section);
        } catch (error) {
            panel.dispose();
            globalThis.logger.error('Could not open exCPH settings', error);
            void vscode.window.showErrorMessage(
                `无法打开 exCPH 设置：${String(error)}`,
            );
        }
    }

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        private readonly context: SettingsContext,
        section?: string,
    ) {
        this.definitions = readSettingsCatalog(context.extensionUri.fsPath);
        this.initialSection = section;
        panel.onDidDispose(
            () => {
                this.disposed = true;
                void setShortcutCapture(false).catch((error) =>
                    globalThis.logger.error('Could not release shortcut capture', error),
                );
                LanguageSettingsPanel.current = undefined;
                for (const item of this.disposables) item.dispose();
            },
            undefined,
            context.subscriptions,
        );
        this.disposables.push(
            panel.onDidChangeViewState((event) => {
                if (!event.webviewPanel.active) {
                    void setShortcutCapture(false).catch((error) =>
                        globalThis.logger.error('Could not release shortcut capture', error),
                    );
                    this.post({ type: 'shortcut-capture', active: false });
                }
            }),
            panel.webview.onDidReceiveMessage((message: unknown) =>
                this.enqueue(message),
            ),
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (event.affectsConfiguration('excph'))
                    this.enqueue({ type: 'refresh' });
            }),
            vscode.workspace.onDidChangeWorkspaceFolders(() =>
                this.enqueue({ type: 'refresh' }),
            ),
        );
        panel.webview.html = settingsHtml(
            crypto.randomBytes(18).toString('base64'),
        );
    }

    private post(message: unknown) {
        if (!this.disposed) void this.panel.webview.postMessage(message);
    }

    private enqueue(message: unknown) {
        this.queue = this.queue
            .then(() => this.handle(message))
            .catch((error) => {
                globalThis.logger.error(
                    'exCPH settings operation failed',
                    error,
                );
                const text =
                    error instanceof Error ? error.message : String(error);
                this.post({ type: 'error', message: `设置操作失败：${text}` });
                void vscode.window.showErrorMessage(`exCPH 设置：${text}`);
            });
    }

    private workspaceAvailable() {
        return Boolean(
            vscode.workspace.workspaceFile ||
                vscode.workspace.workspaceFolders?.length,
        );
    }

    private snapshot(): SettingsSnapshot {
        const config = vscode.workspace.getConfiguration('excph');
        const legacyCase = config.inspect<SettingValue>('general.problemIndexCase');
        const profiles = getLanguageProfiles(this.context);
        if (!this.workspaceAvailable()) this.scope = 'user';
        const settings = this.definitions.map((definition) => {
            const inspected = config.inspect<SettingValue>(definition.key);
            let stored = this.scope === 'workspace'
                ? inspected?.workspaceValue
                : inspected?.globalValue;
            let effective = config.get<SettingValue>(
                definition.key,
                definition.defaultValue,
            );
            if (definition.indexCaseFor) {
                stored ??= this.scope === 'workspace'
                    ? legacyCase?.workspaceValue
                    : legacyCase?.globalValue;
                effective = resolveProblemIndexCase(inspected, legacyCase);
            }
            return {
                ...definition,
                effective,
                value: stored ?? (this.scope === 'user' ? definition.defaultValue : effective),
                explicit: stored !== undefined,
                overridden: this.scope === 'user' && (
                    inspected?.workspaceValue !== undefined ||
                    Boolean(definition.indexCaseFor && legacyCase?.workspaceValue !== undefined)
                ),
            };
        });
        const regex = '[\\p{L}]+|[0-9]+';
        for (const setting of settings) {
            const site = (Object.keys(fileNameSettings) as FileNameSite[]).find(
                (site) => fileNameSettings[site] === setting.key,
            );
            if (!site) continue;
            const caseValue = settings.find(
                (item) => item.key === problemIndexCaseSettings[site],
            )?.value;
            const indexCase = caseValue === 'upper' || caseValue === 'lower'
                ? caseValue
                : 'preserve';
            setting.options = setting.options?.map((option) => {
                try {
                    return {
                        ...option,
                        label: composeFileName(
                            fileNameExamples[site],
                            String(option.value),
                            indexCase,
                            regex,
                        ),
                    };
                } catch {
                    return option;
                }
            });
        }
        return {
            scope: this.scope,
            workspaceAvailable: this.workspaceAvailable(),
            shortcuts: readShortcuts().filter((shortcut) => shortcut.command === 'cph.submitSolution' ||
                Number(shortcut.command.replace('cph.runTestCases', '') || 1) <= maxLanguageRunCount()),
            shortcutCodes: [...shortcutCodes],
            settings,
            languages: enabledLanguagesFirst(
                languages.map(([id, label]) => ({
                    id,
                    label,
                    enabled: profiles[id].enabled,
                    template: profiles[id].template,
                    fields: id === 'c' ? [{ key: 'outputArg', label: '输出参数', value: profiles[id].outputArg ?? '-o' }] : [],
                    runs: profiles[id].runs!.map((run) => {
                        const interpreted = id === 'python' || id === 'ruby';
                        const kind = interpreted ? '解释器' : id === 'js' ? '运行' : '编译';
                        return {
                            id: run.id,
                            fields: [
                                { key: 'name', label: '名称', value: run.name },
                                { key: 'command', label: interpreted ? kind : `${kind}命令`, value: run.command },
                                { key: 'args', label: `${kind}参数`, value: run.args },
                            ],
                        };
                    }),
                })),
            ),
        };
    }

    private async handle(raw: unknown) {
        if (this.disposed) return;
        if (!raw || typeof raw !== 'object')
            throw new Error('无效的设置请求。');
        const message = raw as Record<string, unknown>;
        const type = message.type;
        if (type === 'shortcut-capture') {
            if (!Number.isSafeInteger(message.requestId) || typeof message.active !== 'boolean')
                throw new Error('无效的快捷键录入请求。');
            try {
                const active = message.active && this.panel.active;
                await setShortcutCapture(active);
                this.post({
                    type: 'shortcut-capture',
                    requestId: message.requestId,
                    active: active && this.panel.active && isShortcutCaptureActive(),
                });
            } catch (error) {
                this.post({
                    type: 'shortcut-capture',
                    requestId: message.requestId,
                    active: false,
                    error: error instanceof Error ? error.message : String(error),
                });
            }
            return;
        }
        if (type === 'ready' || type === 'scope' || type === 'refresh') {
            if (type !== 'refresh') {
                if (message.scope !== 'user' && message.scope !== 'workspace')
                    throw new Error('无效的设置范围。');
                this.scope = message.scope;
            }
            this.post({ type: 'snapshot', snapshot: this.snapshot() });
            if (type === 'ready' && this.initialSection) {
                this.post({
                    type: 'select-section',
                    section: this.initialSection,
                });
                this.initialSection = undefined;
            }
            return;
        }
        if (!Number.isSafeInteger(message.requestId))
            throw new Error('设置请求缺少编号。');
        try {
            let cancelled = false;
            let warning: string | undefined;
            if (
                type === 'setting' ||
                type === 'reset-setting' ||
                type === 'choose-save-folder'
            ) {
                if (message.scope !== 'user' && message.scope !== 'workspace')
                    throw new Error('无效的设置范围。');
                if (message.scope === 'workspace' && !this.workspaceAvailable())
                    throw new Error('请先打开工作区，再保存工作区设置。');
                const definition = this.definitions.find(
                    (item) => item.key === message.key,
                );
                if (!definition) throw new Error('未知的 exCPH 设置。');
                const target =
                    message.scope === 'workspace'
                        ? vscode.ConfigurationTarget.Workspace
                        : vscode.ConfigurationTarget.Global;
                let value: SettingValue | undefined;
                if (type === 'choose-save-folder') {
                    if (definition.key !== 'general.saveLocation')
                        throw new Error('此设置不是文件夹路径。');
                    const selected = await vscode.window.showOpenDialog({
                        title: '选择生成文件保存目录',
                        canSelectFiles: false,
                        canSelectFolders: true,
                        canSelectMany: false,
                    });
                    value = selected?.[0]?.fsPath;
                    cancelled = value === undefined;
                } else if (type === 'setting')
                    value = validateSetting(definition, message.value);
                if (!cancelled) {
                    if (value !== undefined) validateSetting(definition, value);
                    await vscode.workspace
                        .getConfiguration('excph')
                        .update(definition.key, value, target);
                }
            } else if (
                type === 'toggle' ||
                type === 'update' ||
                type === 'add-run' ||
                type === 'delete-run' ||
                type === 'update-run' ||
                type === 'choose-template'
            ) {
                const language = languages.find(
                    ([id]) => id === message.language,
                );
                if (!language) throw new Error('未知的语言。');
                let chosen: string | undefined;
                if (type === 'choose-template') {
                    const selected = await vscode.window.showOpenDialog({
                        title: `选择 ${language[1]} 模板文件`,
                        canSelectFiles: true,
                        canSelectFolders: false,
                        canSelectMany: false,
                    });
                    chosen = selected?.[0]?.fsPath;
                    cancelled = chosen === undefined;
                }
                // Read after an asynchronous file dialog so other edits are not overwritten.
                if (!cancelled) {
                    const profiles = getLanguageProfiles(this.context);
                    const profile = profiles[language[0]];
                    if (type === 'add-run') {
                        const first = profile.runs![0];
                        const id = profile.nextRunId!;
                        profile.runs!.push({ ...first, id, name: `运行 ${profile.runs!.length + 1}` });
                        profile.nextRunId = id + 1;
                    } else if (type === 'delete-run' || type === 'update-run') {
                        const run = profile.runs!.find((run) => run.id === message.runId);
                        if (!run) throw new Error('未知的运行配置。');
                        if (type === 'delete-run') {
                            if (profile.runs!.length === 1) throw new Error('每种语言至少保留一种运行。');
                            profile.runs = profile.runs!.filter((item) => item !== run);
                        } else {
                            if (typeof message.value !== 'string') throw new Error('无效的运行配置。');
                            if (message.field === 'name') {
                                const name = message.value.trim();
                                if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name))
                                    throw new Error('运行名称须为 1 至 40 个字符，不能含换行。');
                                run.name = name;
                            } else if (message.field === 'command') {
                                if (!message.value.trim()) throw new Error('命令不能为空。');
                                run.command = message.value;
                            } else if (message.field === 'args') run.args = message.value;
                            else throw new Error('无效的运行配置字段。');
                        }
                    } else if (type === 'toggle') {
                        if (typeof message.enabled !== 'boolean')
                            throw new Error('语言开关必须是布尔值。');
                        if (
                            !message.enabled &&
                            profile.enabled &&
                            Object.values(profiles).filter(
                                (item) => item.enabled,
                            ).length === 1
                        )
                            throw new Error('至少需要勾选一种默认语言。');
                        profile.enabled = message.enabled;
                    } else {
                        const field =
                            type === 'choose-template'
                                ? 'template'
                                : message.field;
                        const value =
                            type === 'choose-template' ? chosen : message.value;
                        if (
                            typeof value !== 'string' ||
                            !this.updateLanguage(profile, field, value)
                        )
                            throw new Error('无效的语言配置字段。');
                    }
                    await saveLanguageProfiles(this.context, profiles);
                    setRunProfileSource(getJudgeViewProvider().problemPath);
                    getJudgeViewProvider().extensionToJudgeViewMessage({
                        command: 'output-view-settings',
                        settings: getOutputViewSettings(),
                    });
                }
            } else if (type === 'shortcut') {
                if (
                    typeof message.command !== 'string' ||
                    !isShortcutCommand(message.command)
                )
                    throw new Error('未知的快捷键。');
                warning = await saveShortcut(message.command, message.key);
            } else if (type === 'command') {
                if (
                    typeof message.command !== 'string' ||
                    !actions.has(message.command)
                )
                    throw new Error('未知的设置操作。');
                await vscode.commands.executeCommand(message.command);
            } else throw new Error('未知的设置请求。');
            this.post({
                type: 'result',
                requestId: message.requestId,
                ok: true,
                cancelled,
                warning,
                snapshot: this.snapshot(),
            });
        } catch (error) {
            const text = error instanceof Error ? error.message : String(error);
            globalThis.logger.error('Could not save exCPH settings', error);
            this.post({
                type: 'result',
                requestId: message.requestId,
                ok: false,
                error: text,
                snapshot: this.snapshot(),
            });
            void vscode.window.showErrorMessage(`exCPH 设置保存失败：${text}`);
        }
    }

    private updateLanguage(
        profile: StoredLanguageProfile,
        field: unknown,
        value: string,
    ): boolean {
        switch (field) {
            case 'template':
                profile.template = value;
                return true;
            case 'command':
                if (!value.trim()) throw new Error('命令不能为空。');
                profile.command = value;
                return true;
            case 'args':
                profile.args = value;
                return true;
            case 'secondaryCommand':
                if (!value.trim()) throw new Error('命令不能为空。');
                profile.secondaryCommand = value;
                return true;
            case 'secondaryArgs':
                profile.secondaryArgs = value;
                return true;
            case 'outputArg':
                if (profile.outputArg === undefined) return false;
                profile.outputArg = value;
                return true;
            case 'secondaryOutputArg':
                if (profile.outputArg === undefined) return false;
                profile.secondaryOutputArg = value;
                return true;
            default:
                return false;
        }
    }
}
