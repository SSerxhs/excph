import * as vscode from 'vscode';
import { applyAutomaticChecker, showAutomaticCheckerNotice } from '../automaticChecker';
import type { Problem } from '../types';

jest.mock('vscode', () => ({ window: { showInformationMessage: jest.fn() } }), { virtual: true });

const problem = (): Problem => ({
    name: 'test', url: 'https://codeforces.com/problemset/problem/352/D',
    srcPath: 'C:\\test\\352D.cpp', group: '', timeLimit: 1000, memoryLimit: 256, interactive: false,
    outputFormat: 'Absolute or relative error must not exceed 1e-6.',
    tests: [{ id: 1, input: '1', output: '1.00000' }],
});

describe('optional automatic checker import', () => {
    test('selects only a fully proven preset and leaves other imports on default', () => {
        const task = problem();
        applyAutomaticChecker(task);
        expect(task.customCheckerPath).toBe('builtin:rcmp6');
        expect(task.automaticChecker).toMatchObject({ id: 'rcmp6' });
        for (const outputFormat of [undefined, '', 'absolute error < 1e-6']) {
            const fallback = { ...problem(), outputFormat };
            applyAutomaticChecker(fallback);
            expect(fallback.customCheckerPath).toBeUndefined();
            expect(fallback.tests).toEqual(problem().tests);
        }
    });
    test('reimport respects explicit default, custom checker and manually emptied path', () => {
        for (const customCheckerPath of ['builtin:trimcmp', 'checker.py', '']) {
            const task = problem();
            applyAutomaticChecker(task, { ...problem(), customCheckerPath, checkerManuallySelected: true });
            expect(task.customCheckerPath).toBe(customCheckerPath);
            expect(task.automaticChecker).toBeUndefined();
        }
        const task = problem();
        applyAutomaticChecker(task, { ...problem(), customCheckerPath: 'checker.py' });
        expect(task.customCheckerPath).toBe('checker.py');
    });
    test('missing metadata clears a previous automatic choice on reimport', () => {
        const previous = problem();
        applyAutomaticChecker(previous);
        const task = { ...problem(), outputFormat: undefined };
        applyAutomaticChecker(task, previous);
        expect(task.customCheckerPath).toBeUndefined();
    });
    test('notice is persistent, shown once, and never emitted after manual selection', async () => {
        const storage = new Map<string, string>();
        globalThis.context = { workspaceState: {
            get: (key: string) => storage.get(key),
            update: async (key: string, value: string) => { storage.set(key, value); },
        } } as unknown as vscode.ExtensionContext;
        jest.mocked(vscode.window.showInformationMessage).mockClear();
        const task = problem();
        applyAutomaticChecker(task);
        await showAutomaticCheckerNotice(task);
        await showAutomaticCheckerNotice({ ...task });
        expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
        expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('已自动识别为 rcmp6');
        await showAutomaticCheckerNotice({ ...task, checkerManuallySelected: true });
        await showAutomaticCheckerNotice({ ...task, customCheckerPath: 'builtin:wcmp' });
        expect(vscode.window.showInformationMessage).toHaveBeenCalledTimes(1);
    });
});
