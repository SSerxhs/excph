import * as vscode from 'vscode';
import fs from 'fs';
import path from 'path';
import { LanguageSettingsPanel } from '../LanguageSettingsPanel';
import {
    readSettingsCatalog,
    validateSetting,
    SettingsSnapshot,
} from '../settings/SettingsCatalog';
import { LANGUAGE_SETTINGS_KEY } from '../languageSettingsStore';
import { getJudgeViewProvider } from '../extension';

jest.mock('../extension', () => ({
    getJudgeViewProvider: jest.fn(() => ({ extensionToJudgeViewMessage: jest.fn() })),
}));

jest.mock(
    'vscode',
    () => ({
        window: {
            createWebviewPanel: jest.fn(),
            showOpenDialog: jest.fn(),
            showErrorMessage: jest.fn(),
        },
        workspace: {
            getConfiguration: jest.fn(),
            workspaceFolders: [{ name: 'fixture' }],
            onDidChangeConfiguration: jest.fn(),
            onDidChangeWorkspaceFolders: jest.fn(),
            fs: { readFile: jest.fn() },
        },
        commands: { executeCommand: jest.fn() },
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        ViewColumn: { Active: -1 },
        Uri: {
            file: (fsPath: string) => ({ fsPath }),
            parse: (value: string) => ({ toString: () => value }),
        },
    }),
    { virtual: true },
);

const root = path.resolve(__dirname, '..', '..');
const definitions = readSettingsCatalog(root);
const find = (key: string) => definitions.find((item) => item.key === key)!;
describe('Unified settings catalog', () => {
    test('covers every contributed setting exactly once, using manifest defaults and translations', () => {
        const manifest = JSON.parse(
            fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
        );
        expect(definitions.map((item) => `excph.${item.key}`).sort()).toEqual(
            Object.entries(manifest.contributes.configuration.properties)
                .filter(([key, property]: [string, any]) => !key.startsWith('excph.shortcuts.') && !property.deprecationMessage)
                .map(([key]) => key)
                .sort(),
        );
        for (const item of definitions) {
            expect(typeof item.defaultValue).toBe(item.type);
            expect(item.description).not.toMatch(/^%/);
        }
        expect(find('general.outputLayout').defaultValue).toBe('sideBySide');
        expect(find('general.codeforcesProblemIndexCase')).toMatchObject({
            defaultValue: 'preserve',
            group: 'import',
            indexCaseFor: 'codeforces',
        });
        expect(find('submission.pythonRuntimePreference').title).toBe(
            'Python 运行时优先级',
        );
        expect(find('general.saveLocation').group).toBe('import');
        expect(find('general.testMode')).toBeUndefined();
        expect(find('general.wordRegex')).toBeUndefined();
        expect(find('general.doTemplateFileVariableReplacement')).toBeUndefined();
        expect(find('run.secondEnabled')).toBeUndefined();
        expect(find('general.retainWebviewContext')).toBeUndefined();
        expect(find('general.autoShowJudge')).toBeUndefined();
    });
    test('keeps guarded default command names and generates configurable proxies', () => {
        const manifest = JSON.parse(
            fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
        );
        expect(manifest.contributes.keybindings).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ key: 'ctrl+alt+b', command: 'cph.runTestCases' }),
                expect.objectContaining({ key: 'ctrl+alt+s', command: 'cph.submitSolution' }),
                expect.objectContaining({ key: 'ctrl+alt+[KeyA]', command: 'cph.dispatchShortcut' }),
            ]),
        );
        for (const binding of manifest.contributes.keybindings.filter(
            (item: { command: string }) => ['cph.runTestCases', 'cph.submitSolution', 'cph.dispatchShortcut'].includes(item.command),
        )) expect(binding.when).toContain('!excph.recordingShortcut');
        expect(manifest.contributes.commands).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    command: 'cph.configureShortcuts',
                    title: 'exCPH：快捷键设置',
                }),
            ]),
        );
    });
    test.each([-1, 0.5, Infinity, NaN, 2147483648, '1000'])(
        'rejects invalid timeout %s',
        (value) => {
            expect(() =>
                validateSetting(find('general.timeOut'), value),
            ).toThrow();
        },
    );
    test.each([0, 1, 50, 99])('applies the soft timeout minimum to %s', (value) => {
        expect(validateSetting(find('general.timeOut'), value)).toBe(100);
    });
    test('validates enums, booleans, regex and folder paths rather than silently coercing input', () => {
        expect(() =>
            validateSetting(find('general.outputLayout'), 'diagonal'),
        ).toThrow();
        expect(() =>
            validateSetting(find('general.ignoreSTDERROR'), 'false'),
        ).toThrow();
        expect(() =>
            validateSetting(
                find('general.saveLocation'),
                path.join(root, 'package.json'),
            ),
        ).toThrow();
        expect(() =>
            validateSetting(find('general.saveLocation'), 'relative'),
        ).toThrow();
        expect(validateSetting(find('general.saveLocation'), root)).toBe(root);
        expect(validateSetting(find('general.timeOut'), 5000)).toBe(5000);
    });
});

describe('Unified settings host', () => {
    let receive: (message: unknown) => void;
    let disposePanel: () => void;
    let configChanged: (event: vscode.ConfigurationChangeEvent) => void;
    const sent: Array<Record<string, unknown>> = [];
    const user = new Map<string, unknown>();
    const workspace = new Map<string, unknown>();
    const stored = new Map<string, unknown>();
    const write = jest.fn(
        async (key: string, value: unknown, target: number) => {
            const values = target === 1 ? user : workspace;
            if (value === undefined) values.delete(key);
            else values.set(key, value);
        },
    );
    const languageWrite = jest.fn(async (key: string, value: unknown) => {
        stored.set(key, value);
    });
    const disposable = { dispose: jest.fn() };
    const htmlSet = jest.fn();
    const context = {
        extensionUri: vscode.Uri.file(root),
        globalState: {
            get: <T>(key: string, defaultValue?: T) =>
                (stored.get(key) ?? defaultValue) as T,
            update: languageWrite,
            setKeysForSync: jest.fn(),
            keys: () => [...stored.keys()],
        },
        subscriptions: [],
    };
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    const send = async (message: object) => {
        receive(message);
        for (let i = 0; i < 5; i++) await tick();
    };
    const result = () =>
        sent.filter((item) => item.type === 'result').slice(-1)[0];
    const lastSnapshot = () =>
        sent.filter((item) => item.snapshot).slice(-1)[0]
            .snapshot as SettingsSnapshot;
    beforeEach(() => {
        jest.clearAllMocks();
        user.clear();
        workspace.clear();
        stored.clear();
        sent.length = 0;
        globalThis.context = context as unknown as vscode.ExtensionContext;
        globalThis.logger = { error: jest.fn(), log: jest.fn(), warn: jest.fn() };
        jest.mocked(vscode.workspace.fs.readFile).mockResolvedValue(Buffer.from('[]'));
        jest.mocked(vscode.commands.executeCommand).mockResolvedValue(undefined);
        Object.defineProperty(vscode.workspace, 'workspaceFolders', {
            configurable: true,
            value: [{ name: 'fixture' }],
        });
        jest.mocked(vscode.workspace.getConfiguration).mockImplementation(
            () =>
                ({
                    has: (key: string) => Boolean(find(key)),
                    get: (key: string, defaultValue?: unknown) =>
                        workspace.get(key) ??
                        user.get(key) ??
                        find(key)?.defaultValue ??
                        defaultValue,
                    inspect: (key: string) => ({
                        key,
                        globalValue: user.get(key),
                        workspaceValue: workspace.get(key),
                        defaultValue: find(key)?.defaultValue,
                    }),
                    update: write,
                }) as vscode.WorkspaceConfiguration,
        );
        jest.mocked(
            vscode.workspace.onDidChangeConfiguration,
        ).mockImplementation((listener) => {
            configChanged = listener;
            return disposable;
        });
        jest.mocked(
            vscode.workspace.onDidChangeWorkspaceFolders,
        ).mockReturnValue(disposable);
        const webview: vscode.Webview = {
            html: '',
            options: {},
            cspSource: 'fixture',
            asWebviewUri: (uri) => uri,
            postMessage: jest.fn(async (message: Record<string, unknown>) => {
                sent.push(message);
                return true;
            }),
            onDidReceiveMessage: (listener: typeof receive) => {
                receive = listener;
                return disposable;
            },
        };
        Object.defineProperty(webview, 'html', { set: htmlSet });
        jest.mocked(vscode.window.createWebviewPanel).mockReturnValue({
            viewType: 'cph.languageSettings',
            title: 'exCPH Settings',
            options: {},
            viewColumn: vscode.ViewColumn.Active,
            active: true,
            visible: true,
            dispose: () => disposePanel(),
            onDidChangeViewState: () => disposable,
            webview,
            reveal: jest.fn(),
            onDidDispose: (listener: () => void) => {
                disposePanel = listener;
                return disposable;
            },
        });
        LanguageSettingsPanel.show(context);
    });
    afterEach(() => disposePanel());
    test('saved shortcut warnings reach the UI as success and clear on a later clean save', async () => {
        jest.mocked(vscode.workspace.fs.readFile).mockResolvedValue(
            Buffer.from(JSON.stringify([
                { key: 'ctrl+q', command: 'cph.dispatchShortcut', args: 'ctrl+[KeyQ]' },
                { key: 'ctrl+r', command: 'cph.dispatchShortcut', args: 'ctrl+[KeyR]' },
                { key: 'ctrl+q', command: 'fixture.otherCommand', when: 'editorTextFocus' },
            ])),
        );
        jest.mocked(vscode.commands.executeCommand).mockImplementation(async (command) =>
            command === '_getAllCommands' ? [] : undefined);
        await send({ type: 'ready', scope: 'user' });
        await send({
            type: 'shortcut', command: 'cph.runTestCases', key: 'ctrl+[KeyQ]', requestId: 1,
        });
        expect(result()).toMatchObject({ ok: true, requestId: 1 });
        expect(globalThis.logger.warn).not.toHaveBeenCalled();
        expect(result().warning).toEqual(expect.stringMatching(/^已保存。.*fixture.otherCommand/));
        expect(result().error).toBeUndefined();
        expect(write).toHaveBeenLastCalledWith('run', 'ctrl+[KeyQ]', 1);
        expect(lastSnapshot().shortcuts).toContainEqual(
            expect.objectContaining({ command: 'cph.runTestCases', key: 'ctrl+[KeyQ]' }),
        );
        expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();

        await send({
            type: 'shortcut', command: 'cph.runTestCases', key: 'ctrl+[KeyR]', requestId: 2,
        });
        expect(result()).toMatchObject({ ok: true, requestId: 2 });
        expect(result().warning).toBeUndefined();
        expect(user.get('run')).toBe('ctrl+[KeyR]');

        await send({
            type: 'shortcut', command: 'cph.runTestCases', key: 'ctrl+alt+[KeyS]', requestId: 3,
        });
        expect(result()).toMatchObject({ ok: false, requestId: 3 });
        expect(result().warning).toBeUndefined();
        expect(user.get('run')).toBe('ctrl+[KeyR]');
    });
    test('language runs are independent, support add/delete, and protect the last run', async () => {
        stored.set(LANGUAGE_SETTINGS_KEY, {cpp:{enabled:true,template:'',command:'g++',args:'-g'}});
        await send({type:'ready',scope:'user'});
        expect(lastSnapshot().languages.find(item => item.id === 'cpp')?.fields).toEqual([]);
        expect(lastSnapshot().languages.find(item => item.id === 'cpp')?.runs).toHaveLength(1);
        await send({type:'add-run',language:'cpp',requestId:1});
        expect(result().ok).toBe(true);
        await send({type:'update-run',language:'cpp',runId:2,field:'name',value:'优化',requestId:2});
        await send({type:'update-run',language:'cpp',runId:2,field:'command',value:'clang++',requestId:3});
        await send({type:'update-run',language:'cpp',runId:2,field:'args',value:'-O2',requestId:4});
        expect(result().ok).toBe(true);
        expect(lastSnapshot().languages.find(item => item.id === 'cpp')?.runs?.[1].fields).toEqual([
            {key:'name',label:'名称',value:'优化'},
            {key:'command',label:'编译命令',value:'clang++'},
            {key:'args',label:'编译参数',value:'-O2'},
        ]);
        expect(lastSnapshot().languages.find(item => item.id === 'python')?.runs).toHaveLength(1);
        await send({type:'delete-run',language:'cpp',runId:1,requestId:5});
        await send({type:'add-run',language:'cpp',requestId:6});
        expect(lastSnapshot().languages.find(item => item.id === 'cpp')?.runs?.map(run => run.id)).toEqual([2,3]);
        await send({type:'delete-run',language:'cpp',runId:3,requestId:7});
        await send({type:'delete-run',language:'cpp',runId:2,requestId:8});
        expect(result()).toMatchObject({ok:false,error:'每种语言至少保留一种运行。'});
        await send({type:'update-run',language:'cpp',runId:2,field:'command',value:' ',requestId:9});
        expect(result()).toMatchObject({ok:false,error:'命令不能为空。'});
        await send({type:'update-run',language:'cpp',runId:2,field:'args',value:'',requestId:10});
        expect(result().ok).toBe(true);
    });

    test('writes selected scope, reports workspace override, and resets only selected scope', async () => {
        workspace.set('general.timeOut', 8000);
        await send({ type: 'ready', scope: 'user' });
        let timeout = lastSnapshot().settings.find(
            (item) => item.key === 'general.timeOut',
        )!;
        expect(timeout).toMatchObject({
            value: 3000,
            effective: 8000,
            overridden: true,
        });
        await send({
            type: 'setting',
            requestId: 1,
            scope: 'user',
            key: 'general.timeOut',
            value: 5000,
        });
        expect(write).toHaveBeenLastCalledWith('general.timeOut', 5000, 1);
        expect(result().ok).toBe(true);
        await send({ type: 'scope', scope: 'workspace' });
        await send({
            type: 'reset-setting',
            requestId: 2,
            scope: 'workspace',
            key: 'general.timeOut',
        });
        timeout = lastSnapshot().settings.find(
            (item) => item.key === 'general.timeOut',
        )!;
        expect(timeout).toMatchObject({
            value: 5000,
            effective: 5000,
            explicit: false,
        });
        expect(user.get('general.timeOut')).toBe(5000);
        expect(htmlSet).toHaveBeenCalledTimes(1);
    });
    test('external settings and reopen use messages, not document replacement', async () => {
        await send({ type: 'ready', scope: 'user' });
        user.set('general.outputLayout', 'stacked');
        configChanged({ affectsConfiguration: () => true });
        await tick();
        await tick();
        expect(
            lastSnapshot().settings.find(
                (item) => item.key === 'general.outputLayout',
            )?.value,
        ).toBe('stacked');
        LanguageSettingsPanel.show(context, 'languages');
        await tick();
        expect(sent).toContainEqual({
            type: 'select-section',
            section: 'languages',
        });
        expect(htmlSet).toHaveBeenCalledTimes(1);
    });
    test('rejects arbitrary settings, commands and types with visible failure', async () => {
        for (const message of [
            {
                type: 'setting',
                key: 'terminal.integrated.env.windows',
                value: 'bad',
            },
            { type: 'setting', key: 'general.timeOut', value: -1 },
            { type: 'command', command: 'workbench.action.closeWindow' },
        ]) {
            await send({ ...message, scope: 'user', requestId: 1 });
            expect(result().ok).toBe(false);
        }
        expect(write).not.toHaveBeenCalled();
        expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(3);
    });
    test('a failed write never reports success and leaves the existing value intact', async () => {
        user.set('general.timeOut', 4000);
        write.mockRejectedValueOnce(new Error('Fixture access denied'));
        await send({
            type: 'setting',
            key: 'general.timeOut',
            value: 5000,
            scope: 'user',
            requestId: 1,
        });
        expect(result()).toMatchObject({
            ok: false,
            error: 'Fixture access denied',
        });
        expect(user.get('general.timeOut')).toBe(4000);
    });
    test('does not fall back to user settings when workspace saving is unavailable', async () => {
        Object.defineProperty(vscode.workspace, 'workspaceFolders', {
            configurable: true,
            value: undefined,
        });
        await send({ type: 'ready', scope: 'workspace' });
        expect(lastSnapshot()).toMatchObject({
            scope: 'user',
            workspaceAvailable: false,
        });
        await send({
            type: 'setting',
            key: 'general.timeOut',
            value: 5000,
            scope: 'workspace',
            requestId: 1,
        });
        expect(result().ok).toBe(false);
        expect(write).not.toHaveBeenCalled();
    });
    test('cancelled folder dialog does not clear settings', async () => {
        jest.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce(
            undefined,
        );
        await send({
            type: 'choose-save-folder',
            key: 'general.saveLocation',
            scope: 'user',
            requestId: 1,
        });
        expect(result()).toMatchObject({ ok: true, cancelled: true });
        expect(write).not.toHaveBeenCalled();
    });
    test('serializes rapid language writes and keeps one enabled language', async () => {
        receive({
            type: 'update',
            language: 'cpp',
            field: 'command',
            value: 'clang++',
            requestId: 1,
        });
        await send({
            type: 'update',
            language: 'cpp',
            field: 'args',
            value: '-O2',
            requestId: 2,
        });
        expect(stored.get(LANGUAGE_SETTINGS_KEY)).toMatchObject({
            cpp: { command: 'clang++', args: '-O2' },
        });
        await send({
            type: 'toggle',
            language: 'cpp',
            enabled: false,
            requestId: 3,
        });
        expect(result().ok).toBe(false);
        expect(lastSnapshot().languages[0]).toMatchObject({
            id: 'cpp',
            enabled: true,
        });
        expect(htmlSet).toHaveBeenCalledTimes(1);
    });
});
