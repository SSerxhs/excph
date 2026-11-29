import * as vscode from 'vscode';
import { saveShortcut } from '../shortcuts';
import { LANGUAGE_SETTINGS_KEY } from '../languageSettingsStore';

jest.mock('vscode', () => ({
    window: { activeTextEditor: undefined },
    workspace: { getConfiguration: jest.fn(), fs: { readFile: jest.fn() } },
    commands: { executeCommand: jest.fn() },
    Uri: { parse: (value: string) => value },
    ConfigurationTarget: { Global: 1 },
}), { virtual: true });

type Rule = { key: string; command: string; args?: string; when?: string };
const command = 'cph.runTestCases';
const candidate = 'ctrl+alt+[KeyR]';
const previous = 'ctrl+alt+[KeyB]';
const defaultResource = 'vscode://defaultsettings/keybindings.json';
let values: Record<string, unknown>;
let explicit: Record<string, unknown>;
let defaults: Rule[];
let exposed: Array<{ command: string; keybinding: string; label?: string }>;
let cloneInspectedValues: boolean;
const applyUpdate = (setting: string, value: unknown): void => {
    if (value === undefined) {
        delete values[setting];
        delete explicit[setting];
    } else {
        values[setting] = value;
        explicit[setting] = value;
    }
};
const update = jest.fn(async (setting: string, value: unknown) => applyUpdate(setting, value));

beforeEach(() => {
    jest.resetAllMocks();
    globalThis.context = { globalState: { get: () => undefined } } as unknown as vscode.ExtensionContext;
    (vscode.window as any).activeTextEditor = undefined;
    values = { run: previous, submit: 'ctrl+alt+[KeyS]' };
    explicit = { run: previous };
    cloneInspectedValues = false;
    defaults = [{ key: 'ctrl+alt+r', command: 'cph.dispatchShortcut', args: candidate }];
    exposed = [];
    update.mockImplementation(async (setting, value) => applyUpdate(setting, value));
    (vscode.workspace.getConfiguration as jest.Mock).mockImplementation((section: string) => ({
        get: (setting: string, fallback: unknown) => section === 'excph.shortcuts'
            ? values[setting] ?? fallback : fallback,
        inspect: (setting: string) => ({
            globalValue: cloneInspectedValues && explicit[setting] !== undefined
                ? JSON.parse(JSON.stringify(explicit[setting])) : explicit[setting],
        }),
        update,
    }));
    // Reads are confined to the built-in resource; this suite never opens user files.
    (vscode.workspace.fs.readFile as jest.Mock).mockImplementation(async (uri: string) => {
        if (uri !== defaultResource) throw new Error('Unexpected resource read');
        return Buffer.from(JSON.stringify(defaults));
    });
    (vscode.commands.executeCommand as jest.Mock).mockImplementation(async (name: string) => {
        if (name === '_getAllCommands') return exposed;
        if (name === 'setContext') return undefined;
        throw new Error('Unexpected command');
    });
});

const expectSaved = (): void => {
    expect(values.run).toBe(candidate);
    expect(explicit.run).toBe(candidate);
    expect(update).toHaveBeenCalledWith('run', candidate, vscode.ConfigurationTarget.Global);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'excph.managedShortcut.run', true);
};

const setupExtraRun = (): Record<string, string> => {
    const profiles = {
        cpp: {
            enabled: true, template: '', command: 'g++', args: '',
            runs: [1, 2, 3].map((id) => ({ id, name: `运行 ${id}`, command: 'g++', args: '' })),
        },
    };
    globalThis.context = {
        globalState: { get: (key: string) => key === LANGUAGE_SETTINGS_KEY ? profiles : undefined },
    } as unknown as vscode.ExtensionContext;
    const previousExtra = { '3': 'ctrl+alt+[KeyQ]' };
    applyUpdate('extraRuns', previousExtra);
    cloneInspectedValues = true;
    return previousExtra;
};

test('an uncontested key saves and returns no warning', async () => {
    await expect(saveShortcut(command, candidate)).resolves.toBeUndefined();
    expectSaved();
    expect(vscode.workspace.fs.readFile).toHaveBeenCalledWith(defaultResource);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('_getAllCommands', false);
});

test('a default conflict warns and saves even when its condition is unrelated', async () => {
    defaults.push({ key: 'ctrl+alt+r', command: 'editor.action.example', when: 'terminalFocus' });
    const warning = await saveShortcut(command, candidate);
    expect(warning).toEqual(expect.stringContaining('冲突'));
    expect(warning).toEqual(expect.stringContaining('editor.action.example'));
    expectSaved();
});

test('an exposed primary binding warns with the command label and saves', async () => {
    exposed.push({ command: 'extension.example', keybinding: 'Ctrl+Alt+R', label: '示例命令' });
    const warning = await saveShortcut(command, candidate);
    expect(warning).toEqual(expect.stringContaining('示例命令'));
    expect(warning).toEqual(expect.stringContaining('冲突'));
    expectSaved();
});

test('a chord sharing the first stroke warns and saves', async () => {
    defaults.push({ key: 'ctrl+alt+r ctrl+c', command: 'editor.action.chord' });
    const warning = await saveShortcut(command, candidate);
    expect(warning).toEqual(expect.stringContaining('分段快捷键前缀'));
    expect(warning).toEqual(expect.stringContaining('editor.action.chord'));
    expectSaved();
});

test('an unrecognized exposed label warns about uncertainty and saves', async () => {
    exposed.push({ command: 'extension.unknown', keybinding: 'Ctrl+Alt+UnknownKey', label: '未知标签命令' });
    const warning = await saveShortcut(command, candidate);
    expect(warning).toEqual(expect.stringContaining('无法准确核对'));
    expect(warning).toEqual(expect.stringContaining('未知标签命令'));
    expectSaved();
});

test('missing native mapping is a warning rather than a save failure', async () => {
    defaults = [{ key: 'f5', command: 'editor.action.other' }];
    const warning = await saveShortcut(command, candidate);
    expect(typeof warning).toBe('string');
    expect(warning).toEqual(expect.stringContaining('无法准确核对'));
    expectSaved();
});

test.each(['default resource', 'primary command bindings'])('%s read failures warn and still save', async (source) => {
    if (source === 'default resource') {
        (vscode.workspace.fs.readFile as jest.Mock).mockRejectedValueOnce(new Error('Resource unavailable'));
    } else {
        (vscode.commands.executeCommand as jest.Mock).mockImplementation(async (name: string) => {
            if (name === '_getAllCommands') throw new Error('Bindings unavailable');
            return undefined;
        });
    }
    const warning = await saveShortcut(command, candidate);
    expect(typeof warning).toBe('string');
    expect(warning).toEqual(expect.stringMatching(/读取|核对/));
    expectSaved();
});

test('invalid default JSON produces a warning without discarding the new key', async () => {
    (vscode.workspace.fs.readFile as jest.Mock).mockResolvedValueOnce(Buffer.from('{invalid'));
    const warning = await saveShortcut(command, candidate);
    expect(warning).toEqual(expect.stringMatching(/读取|核对/));
    expectSaved();
});

test.each(['submit', 'run2', 'extraRuns'])('a duplicate %s action remains blocked, including disabled run slots', async (setting) => {
    values[setting] = setting === 'extraRuns' ? { '3': candidate } : candidate;
    await expect(saveShortcut(command, candidate)).rejects.toThrow('不能重复');
    expect(values.run).toBe(previous);
    expect(update).not.toHaveBeenCalled();
    expect(vscode.workspace.fs.readFile).not.toHaveBeenCalled();
});

test('a configuration write that fails after applying the key restores the previous key and rejects', async () => {
    defaults.push({ key: 'ctrl+alt+r', command: 'editor.action.example' });
    const failure = new Error('Configuration write failed');
    update.mockImplementationOnce(async (setting, value) => {
        applyUpdate(setting, value);
        throw failure;
    });
    await expect(saveShortcut(command, candidate)).rejects.toBe(failure);
    expect(values.run).toBe(previous);
    expect(explicit.run).toBe(previous);
    expect(update).toHaveBeenNthCalledWith(1, 'run', candidate, vscode.ConfigurationTarget.Global);
    expect(update).toHaveBeenNthCalledWith(2, 'run', previous, vscode.ConfigurationTarget.Global);
});

test('a context update failure restores the previous key and rejects instead of returning the conflict warning', async () => {
    defaults.push({ key: 'ctrl+alt+r', command: 'editor.action.example' });
    const failure = new Error('Context update failed');
    let failed = false;
    (vscode.commands.executeCommand as jest.Mock).mockImplementation(async (name: string, setting: string) => {
        if (name === '_getAllCommands') return exposed;
        if (name === 'setContext' && setting === 'excph.managedShortcut.run' && !failed) {
            failed = true;
            throw failure;
        }
        return undefined;
    });
    await expect(saveShortcut(command, candidate)).rejects.toBe(failure);
    expect(values.run).toBe(previous);
    expect(explicit.run).toBe(previous);
    expect(update).toHaveBeenNthCalledWith(1, 'run', candidate, vscode.ConfigurationTarget.Global);
    expect(update).toHaveBeenNthCalledWith(2, 'run', previous, vscode.ConfigurationTarget.Global);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'excph.managedShortcut.run', true);
});

test('an extra-run write that applies then fails rolls back even when inspect returns a fresh object', async () => {
    const previousExtra = setupExtraRun();
    const failure = new Error('Extra-run configuration write failed');
    update.mockImplementationOnce(async (setting, value) => {
        applyUpdate(setting, value);
        throw failure;
    });
    await expect(saveShortcut('cph.runTestCases3', candidate)).rejects.toBe(failure);
    expect(values.extraRuns).toEqual(previousExtra);
    expect(explicit.extraRuns).toEqual(previousExtra);
    expect(update).toHaveBeenNthCalledWith(1, 'extraRuns', { '3': candidate }, vscode.ConfigurationTarget.Global);
    expect(update).toHaveBeenNthCalledWith(2, 'extraRuns', previousExtra, vscode.ConfigurationTarget.Global);
});

test('a failed extra-run context update restores the cloned configuration and both key contexts', async () => {
    const previousExtra = setupExtraRun();
    const failure = new Error('Extra-run context update failed');
    let failed = false;
    (vscode.commands.executeCommand as jest.Mock).mockImplementation(async (name: string, setting: string) => {
        if (name === '_getAllCommands') return exposed;
        if (name === 'setContext' && setting === 'excph.extraRunShortcut.ctrl_alt__KeyR_' && !failed) {
            failed = true;
            throw failure;
        }
        return undefined;
    });
    await expect(saveShortcut('cph.runTestCases3', candidate)).rejects.toBe(failure);
    expect(values.extraRuns).toEqual(previousExtra);
    expect(explicit.extraRuns).toEqual(previousExtra);
    expect(update).toHaveBeenNthCalledWith(2, 'extraRuns', previousExtra, vscode.ConfigurationTarget.Global);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'excph.extraRunShortcut.ctrl_alt__KeyR_', false);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'excph.extraRunShortcut.ctrl_alt__KeyQ_', true);
});

test('extra-run rollback preserves a different configuration changed outside the failing save', async () => {
    setupExtraRun();
    const external = { '3': 'ctrl+alt+[KeyT]', '4': 'ctrl+alt+[KeyU]' };
    const failure = new Error('Extra-run context update failed after external edit');
    let failed = false;
    (vscode.commands.executeCommand as jest.Mock).mockImplementation(async (name: string, setting: string) => {
        if (name === '_getAllCommands') return exposed;
        if (name === 'setContext' && setting === 'excph.extraRunShortcut.ctrl_alt__KeyR_' && !failed) {
            failed = true;
            applyUpdate('extraRuns', external);
            throw failure;
        }
        return undefined;
    });
    await expect(saveShortcut('cph.runTestCases3', candidate)).rejects.toBe(failure);
    expect(values.extraRuns).toEqual(external);
    expect(explicit.extraRuns).toEqual(external);
    expect(update).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'excph.extraRunShortcut.ctrl_alt__KeyR_', false);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'excph.extraRunShortcut.ctrl_alt__KeyT_', true);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'excph.extraRunShortcut.ctrl_alt__KeyU_', true);
});
