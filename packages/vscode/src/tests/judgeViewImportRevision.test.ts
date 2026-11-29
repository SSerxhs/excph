import * as vscode from 'vscode';
import fs from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import JudgeViewProvider from '../webview/JudgeView';
import {
    getProblem,
    getProbSaveLocation,
    hasCurrentProblemRevision,
    saveProblem,
} from '../parser';
import { getSaveLocationPref } from '../preferences';
import { getJudgeViewProvider } from '../extension';
import { saveAndRunLocalTests } from '../localJudging';
import runAllAndSave from '../webview/processRunAll';
import { deleteProblemFile } from '../utils';
import type { Problem, WebviewToVSEvent } from '../types';

jest.mock('../preferences', () => ({
    getSaveLocationPref: jest.fn(),
    getOutputViewSettings: jest.fn(() => ({})),
    getDefaultOnlineJudge: jest.fn(() => false),
}));
jest.mock('../extension', () => ({ getJudgeViewProvider: jest.fn() }));
jest.mock('../localJudging', () => ({
    getLocalRunState: jest.fn(() => ({ phase: 'idle' })),
    saveAndRunLocalTests: jest.fn(),
}));
jest.mock('../utils', () => ({ deleteProblemFile: jest.fn() }));
jest.mock('../webview/processRunAll', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../runTestCases', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../compiler', () => ({ onlineJudgeEnv: false }));
jest.mock('../submission', () => ({ getSubmissionManager: jest.fn() }));
jest.mock('../platform/runtime', () => ({ effectivePythonCommand: jest.fn() }));
jest.mock('../runProfiles', () => ({
    readRunProfiles: jest.fn(() => [{ id: 1, name: '运行' }]),
    setRunProfileSource: jest.fn(),
}));
jest.mock('../utils/runOutputFiles', () => ({ deleteRunOutputFile: jest.fn() }));
jest.mock('vscode', () => ({
    window: {
        showQuickPick: jest.fn(async (items) => items[0]),
        showOpenDialog: jest.fn(),
        withProgress: jest.fn(async (_options, task) => task()),
        showInformationMessage: jest.fn(),
        showErrorMessage: jest.fn(),
    },
    ProgressLocation: { Notification: 15 },
}), { virtual: true });

describe('Queued webview writes after a native testcase import', () => {
    let directory: string;
    let problem: Problem;
    let receive: (event: WebviewToVSEvent) => Promise<void>;
    let post: jest.Mock;

    beforeEach(() => {
        jest.clearAllMocks();
        directory = fs.mkdtempSync(path.join(tmpdir(), 'excph-view-revision-'));
        const source = path.join(directory, 'main.cpp');
        fs.writeFileSync(source, 'int main(){}');
        jest.mocked(getSaveLocationPref).mockReturnValue(directory);
        globalThis.logger = { warn: jest.fn(), error: jest.fn() };
        problem = {
            name: 'local', url: '', group: '', srcPath: source,
            interactive: false, memoryLimit: 256, timeLimit: 1000,
            tests: [{ id: 7, input: '1\n', output: '2\n' }],
        };
        saveProblem(source, problem);
        const provider = new JudgeViewProvider({} as vscode.Uri);
        // Keep the actual message handler and focus implementation.
        Object.assign(provider, { _getHtmlForWebview: () => '' });
        post = jest.fn();
        provider.resolveWebviewView({
            webview: {
                postMessage: post,
                onDidReceiveMessage: (callback: typeof receive) => { receive = callback; },
            },
            show: jest.fn(),
        } as unknown as vscode.WebviewView);
        jest.mocked(getJudgeViewProvider).mockReturnValue(provider);
    });
    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

    const importPair = async () => {
        const input = path.join(directory, '1.in');
        const output = path.join(directory, '1.out');
        fs.writeFileSync(input, Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0, 0x0d, 0x0a]));
        fs.writeFileSync(output, '6\r\n');
        jest.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce(
            [input, output].map((fsPath) => ({ fsPath }) as vscode.Uri),
        );
        await receive({ command: 'import-testcase-files', problem: getProblem(problem.srcPath)! });
        return getProblem(problem.srcPath)!;
    };

    test('a save queued before import and delivered after commit cannot remove the new cache', async () => {
        const queuedSave: WebviewToVSEvent = {
            command: 'save',
            problem: { ...problem, tests: [{ ...problem.tests[0], input: 'late edit\n' }] },
        };
        const saved = await importPair();
        expect(saved.importRevision).toMatch(/^[a-f\d]{32}$/);
        expect(saved.tests).toHaveLength(2);
        const metadata = fs.readFileSync(getProbSaveLocation(problem.srcPath));
        const bytes = fs.readFileSync(saved.tests[1].inputFile!);
        // Hold the old frontend message until the host has committed and posted.
        await new Promise<void>((resolve) => setImmediate(resolve));
        post.mockClear();
        await receive(queuedSave);
        expect(fs.readFileSync(getProbSaveLocation(problem.srcPath))).toEqual(metadata);
        expect(fs.readFileSync(saved.tests[1].inputFile!)).toEqual(bytes);
        expect(post).toHaveBeenCalledWith(expect.objectContaining({
            command: 'new-problem', problem: saved,
        }));
    });

    test.each(['run-single-and-save', 'run-all-and-save', 'import-testcase-files', 'delete-tcs'] as const)(
        'late %s cannot use an obsolete snapshot', async (command) => {
            await importPair();
            const metadata = fs.readFileSync(getProbSaveLocation(problem.srcPath));
            const dialogs = jest.mocked(vscode.window.showOpenDialog).mock.calls.length;
            await receive({ command, problem, id: 7 } as WebviewToVSEvent);
            expect(fs.readFileSync(getProbSaveLocation(problem.srcPath))).toEqual(metadata);
            expect(saveAndRunLocalTests).not.toHaveBeenCalled();
            expect(runAllAndSave).not.toHaveBeenCalled();
            expect(deleteProblemFile).not.toHaveBeenCalled();
            expect(vscode.window.showOpenDialog).toHaveBeenCalledTimes(dialogs);
        },
    );

    test('ordinary saves before and after import preserve their revision and edits', async () => {
        const legacy = { ...problem, name: 'legacy edit' };
        await receive({ command: 'save', problem: legacy });
        expect(getProblem(problem.srcPath)?.name).toBe('legacy edit');
        expect(getProblem(problem.srcPath)?.importRevision).toBeUndefined();
        const saved = await importPair();
        const edited = { ...saved, name: 'current edit' };
        await receive({ command: 'save', problem: edited });
        await receive({ command: 'save', problem: { ...edited, group: 'current group' } });
        expect(getProblem(problem.srcPath)).toMatchObject({
            name: 'current edit', group: 'current group', importRevision: saved.importRevision,
        });
        expect(getProblem(problem.srcPath)?.tests).toHaveLength(2);
    });

    test('each successful import invalidates the preceding view revision', async () => {
        const first = await importPair();
        const second = await importPair();
        expect(second.importRevision).not.toBe(first.importRevision);
        expect(second.tests).toHaveLength(3);
        await receive({ command: 'save', problem: first });
        expect(getProblem(problem.srcPath)).toEqual(second);
    });

    test('revision validation reads metadata without reading file testcase bodies', async () => {
        const saved = await importPair();
        const spy = jest.spyOn(fs, 'readFileSync');
        try {
            expect(hasCurrentProblemRevision(saved)).toBe(true);
            expect(hasCurrentProblemRevision(problem)).toBe(false);
            expect(spy.mock.calls.every(([file]) =>
                file === getProbSaveLocation(problem.srcPath),
            )).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });

    test('trusted host saves retain the ability to replace a problem', async () => {
        await importPair();
        saveProblem(problem.srcPath, problem);
        expect(getProblem(problem.srcPath)?.tests).toHaveLength(1);
        expect(getProblem(problem.srcPath)?.importRevision).toBeUndefined();
        expect(hasCurrentProblemRevision(problem)).toBe(true);
    });
});
