import * as vscode from 'vscode';
import { dispatchShortcut, readShortcuts, saveShortcut } from '../shortcuts';
import { readRunProfiles } from '../runProfiles';
import { LANGUAGE_SETTINGS_KEY, StoredLanguageProfile } from '../languageSettingsStore';

jest.mock('vscode', () => ({
    window: { activeTextEditor: undefined },
    workspace: { getConfiguration: jest.fn(), fs: { readFile: jest.fn() } },
    commands: { executeCommand: jest.fn() },
    Uri: { parse: (value: string) => value },
    ConfigurationTarget: { Global: 1 },
}), { virtual: true });

let values: Record<string, unknown>;
let profiles: Record<string, StoredLanguageProfile> | undefined;
const key = 'ctrl+alt+[KeyR]';
const update = jest.fn(async (setting: string, value: unknown) => { values[`shortcuts.${setting}`] = value; });
beforeEach(() => {
    (vscode.window as any).activeTextEditor = undefined;
    profiles = undefined;
    globalThis.context = { globalState: { get: (setting: string) => setting === LANGUAGE_SETTINGS_KEY ? profiles : undefined } } as unknown as vscode.ExtensionContext;
    values = { 'shortcuts.run': 'ctrl+alt+[KeyB]', 'shortcuts.submit': 'ctrl+alt+[KeyS]' };
    jest.clearAllMocks();
    (vscode.workspace.getConfiguration as jest.Mock).mockImplementation((section: string) => {
        const prefix = section === 'excph.shortcuts' ? 'shortcuts' : 'run';
        return {
            get: (setting: string, fallback: unknown) => values[`${prefix}.${setting}`] ?? fallback,
            inspect: (setting: string) => ({ globalValue: values[`explicit.${setting}`] }),
            update: async (setting: string, value: unknown) => {
                await update(setting, value);
                values[`explicit.${setting}`] = value;
            },
        };
    });
    (vscode.workspace.fs.readFile as jest.Mock).mockResolvedValue(Buffer.from(JSON.stringify([
        { key: 'ctrl+alt+r', command: 'cph.dispatchShortcut', args: key },
        { key: 'escape', command: 'voice.disconnect', when: 'voiceActive || '.repeat(1600) + 'voiceReady' },
    ])));
    (vscode.commands.executeCommand as jest.Mock).mockResolvedValue([]);
});

test('shortcut numbering follows the largest language and dispatch uses the active language order', async () => {
    profiles = {
        cpp: {enabled:true,template:'',command:'g++',args:'',runs:[{id:7,name:'调试',command:'g++',args:''}]},
        python: {enabled:false,template:'',command:'python3',args:'',runs:[
            {id:1,name:'CPython',command:'python3',args:''},
            {id:2,name:'PyPy',command:'pypy3',args:''},
            {id:3,name:'检查',command:'python3',args:'-X dev'},
        ]},
    };
    expect(readRunProfiles('a.cpp')).toEqual([{id:7,name:'调试'}]);
    expect(readRunProfiles('a.py')).toHaveLength(3);
    expect(readShortcuts().filter(entry => entry.command.startsWith('cph.runTestCases')).map(entry => entry.name))
        .toEqual(['运行 1','运行 2','运行 3']);
    await saveShortcut('cph.runTestCases3', key);
    expect(values['shortcuts.extraRuns']).toEqual({'3':key});
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'excph.extraRunShortcut.ctrl_alt__KeyR_', true);
    (vscode.commands.executeCommand as jest.Mock).mockClear();
    await dispatchShortcut(key);
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    (vscode.window as any).activeTextEditor = {document:{fileName:'a.py',uri:{fsPath:'a.py'}}};
    await dispatchShortcut(key);
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('cph.runProfileAction',3);
    profiles.python.runs = [profiles.python.runs![0]];
    expect(readShortcuts()[0].name).toBe('运行');
    (vscode.window as any).activeTextEditor = undefined;
});

test('only the first named profile appears until the second is enabled', () => {
    expect(readRunProfiles()).toEqual([{ id: 1, name: '运行' }]);
    values['run.firstName'] = '调试';
    values['run.secondName'] = '优化';
    values['run.secondEnabled'] = true;
    expect(readRunProfiles()).toEqual([{ id: 1, name: '调试' }, { id: 2, name: '优化' }]);
    expect(readShortcuts()).toContainEqual({ command: 'cph.runTestCases2', key: '', name: '运行 2' });
});

test('second shortcut saves independently and dispatches only while enabled', async () => {
    values['run.secondEnabled'] = true;
    await saveShortcut('cph.runTestCases2', key);
    expect(update).toHaveBeenCalledWith('run2', key);
    expect(values['shortcuts.run']).toBe('ctrl+alt+[KeyB]');
    await dispatchShortcut(key);
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('cph.runAction2');
    values['run.secondEnabled'] = false;
    (vscode.commands.executeCommand as jest.Mock).mockClear();
    await dispatchShortcut(key);
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
});

test('disabled second profile and duplicate action keys preserve saved settings', async () => {
    await expect(saveShortcut('cph.runTestCases2', key)).rejects.toThrow('请先在语言内新增对应的运行配置');
    values['run.secondEnabled'] = true;
    await expect(saveShortcut('cph.runTestCases2', values['shortcuts.run'])).rejects.toThrow('不能重复');
    await expect(saveShortcut('cph.runTestCases2', values['shortcuts.submit'])).rejects.toThrow('不能重复');
    expect(update).not.toHaveBeenCalled();
});

test('a disabled second shortcut stays reserved so enabling it cannot disable both actions', async () => {
    values['run.secondEnabled'] = true;
    await saveShortcut('cph.runTestCases2', key);
    values['run.secondEnabled'] = false;
    await expect(saveShortcut('cph.runTestCases', key)).rejects.toThrow('不能重复');
    await expect(saveShortcut('cph.submitSolution', key)).rejects.toThrow('不能重复');
    expect(values['shortcuts.run']).toBe('ctrl+alt+[KeyB]');
    expect(values['shortcuts.submit']).toBe('ctrl+alt+[KeyS]');
    expect(values['shortcuts.run2']).toBe(key);
    values['run.secondEnabled'] = true;
    await dispatchShortcut(key);
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('cph.runAction2');
    await dispatchShortcut('ctrl+alt+[KeyB]');
    expect(vscode.commands.executeCommand).toHaveBeenLastCalledWith('cph.runAction');
});
