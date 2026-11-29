import * as vscode from 'vscode';
import fs from 'fs';
import path from 'path';
import {
    getLanguageProfiles, saveLanguageProfiles, LANGUAGE_DEFAULTS,
    LANGUAGE_SETTINGS_KEY, StoredLanguageProfile,
} from '../languageSettingsStore';
import { migrateLegacyPreferences } from '../preferences';
import { readShortcuts, syncManagedShortcutContexts } from '../shortcuts';
import { readRunProfiles } from '../runProfiles';

jest.mock('vscode', () => ({
    workspace: { getConfiguration: jest.fn() },
    window: { activeTextEditor: undefined },
    commands: { executeCommand: jest.fn().mockResolvedValue(undefined) },
    ConfigurationTarget: { Global: 1, Workspace: 2 },
}), { virtual: true });

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
let configuration: Record<string, unknown>;
let legacy: Record<string, unknown>;
let stored: Record<string, unknown>;
const update = jest.fn(async (key: string, value: unknown, target: number) => {
    if (target !== 1) throw new Error('Unexpected workspace write');
    configuration[`excph.${key}`] = clone(value);
});
const stateUpdate = jest.fn(async (key: string, value: unknown) => { stored[key] = clone(value); });
const setKeysForSync = jest.fn();
const restartContext = (): Pick<vscode.ExtensionContext, 'globalState'> => {
    const context = { globalState: {
        get: <T>(key: string) => stored[key] === undefined ? undefined : clone(stored[key]) as T,
        update: stateUpdate, setKeysForSync,
    } } as unknown as Pick<vscode.ExtensionContext, 'globalState'>;
    globalThis.context = context as vscode.ExtensionContext;
    return context;
};

beforeEach(() => {
    jest.clearAllMocks();
    configuration = {};
    legacy = {};
    stored = {};
    jest.mocked(vscode.workspace.getConfiguration).mockImplementation((section = '') => ({
        has: (key: string) => `${section}.${key}` in (section === 'cph' ? legacy : configuration),
        get: (key: string, fallback?: unknown) => (section === 'cph' ? legacy : configuration)[`${section}.${key}`] ?? fallback,
        inspect: (key: string) => ({ key, globalValue: (section === 'cph' ? legacy : configuration)[`${section}.${key}`] }),
        update,
    }) as vscode.WorkspaceConfiguration);
    restartContext();
});

test('upgrading reuses the established extension identity and language storage key', () => {
    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
    expect(`${manifest.publisher}.${manifest.name}`).toBe('sserxhs.competitive-programming-helper');
    expect(LANGUAGE_SETTINGS_KEY).toBe('excph.languageSettings.v1');
});

test('all languages, disabled choices, templates and arbitrary run IDs survive a fresh extension context', async () => {
    const profiles: Record<string, StoredLanguageProfile> = {};
    for (const [index, [language, defaults]] of Object.entries(LANGUAGE_DEFAULTS).entries()) {
        profiles[language] = { ...defaults,
            enabled: index % 2 === 0, template: `templates/${language}.txt`,
            command: `${language}-compiler`, args: index % 2 ? '' : '-g',
            runs: [
                { id: 4, name: '调试', command: `${language}-compiler`, args: '-g' },
                { id: 8, name: '优化', command: `${language}-compiler`, args: '' },
                { id: 12, name: '检查', command: `${language}-check`, args: '-v' },
            ], nextRunId: 20,
        };
    }
    await saveLanguageProfiles(restartContext(), profiles);
    const saved = clone(stored);
    for (let restart = 0; restart < 2; restart++) {
        const restored = getLanguageProfiles(restartContext());
        for (const [language, expected] of Object.entries(profiles)) {
            expect(restored[language]).toMatchObject(expected);
        }
        expect(readRunProfiles('name.cpp')).toEqual([{ id: 4, name: '调试' }, { id: 8, name: '优化' }, { id: 12, name: '检查' }]);
        restored.cpp.runs![0].args = 'unsaved edit';
        expect(getLanguageProfiles().cpp.runs![0].args).toBe('-g');
    }
    expect(stored).toEqual(saved);
    expect(stateUpdate).toHaveBeenCalledTimes(1);
    expect(setKeysForSync).toHaveBeenCalledWith([LANGUAGE_SETTINGS_KEY]);
});

test('startup retains every saved shortcut and explicit general preference without configuration writes', async () => {
    stored[LANGUAGE_SETTINGS_KEY] = { cpp: { ...LANGUAGE_DEFAULTS.cpp, runs: [
        { id: 1, name: '调试', command: 'clang++', args: '-g' },
        { id: 7, name: '优化', command: 'clang++', args: '-O2' },
        { id: 9, name: '检查', command: 'clang++', args: '-Wall' },
    ] } };
    configuration = {
        'excph.shortcuts.run': 'ctrl+[KeyR]', 'excph.shortcuts.run2': '',
        'excph.shortcuts.extraRuns': { '3': 'ctrl+shift+[KeyR]', '4': 'alt+[KeyR]' },
        'excph.shortcuts.submit': 'ctrl+[KeyS]',
        'excph.general.timeOut': 7000, 'excph.general.ignoreSTDERROR': false,
        'excph.general.outputLayout': 'stacked',
        'excph.general.codeforcesFileNameParts': 'name',
        'excph.general.atCoderFileNameParts': 'name',
        'excph.general.luoguFileNameParts': 'name',
        'excph.general.otherFileNameParts': 'name',
    };
    legacy = { 'cph.general.timeOut': 1000, 'cph.general.ignoreSTDERROR': true };
    const saved = clone(configuration);
    for (let restart = 0; restart < 2; restart++) {
        restartContext();
        await migrateLegacyPreferences();
        await syncManagedShortcutContexts();
        expect(readShortcuts()).toEqual([
            { command: 'cph.runTestCases', name: '运行 1', key: 'ctrl+[KeyR]' },
            { command: 'cph.runTestCases2', name: '运行 2', key: '' },
            { command: 'cph.submitSolution', name: '提交', key: 'ctrl+[KeyS]' },
            { command: 'cph.runTestCases3', name: '运行 3', key: 'ctrl+shift+[KeyR]' },
            { command: 'cph.runTestCases4', name: '运行 4', key: 'alt+[KeyR]' },
        ]);
    }
    expect(configuration).toEqual(saved);
    expect(update).not.toHaveBeenCalled();
    expect(stateUpdate).not.toHaveBeenCalled();
});

test('older two-run language settings migrate in memory while preserving commands, empty flags and output options', () => {
    stored[LANGUAGE_SETTINGS_KEY] = { cpp: { ...LANGUAGE_DEFAULTS.cpp,
        enabled: false, template: 'templates/cpp.txt', command: 'clang++', args: '-g',
        secondaryCommand: 'g++', secondaryArgs: '', secondaryOutputArg: '--output',
    } };
    configuration['excph.run.secondEnabled'] = true;
    configuration['excph.run.firstName'] = '调试';
    configuration['excph.run.secondName'] = '优化';
    const before = clone(stored);
    const profile = getLanguageProfiles(restartContext()).cpp;
    expect(profile.runs).toEqual([
        { id: 1, name: '调试', command: 'clang++', args: '-g' },
        { id: 2, name: '优化', command: 'g++', args: '', outputArg: '--output' },
    ]);
    expect(profile).toMatchObject({ enabled: false, template: 'templates/cpp.txt' });
    expect(stored).toEqual(before);
    expect(stateUpdate).not.toHaveBeenCalled();
});
