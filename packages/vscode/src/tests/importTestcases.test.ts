import * as vscode from 'vscode';
import path from 'path';
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import AdmZip from 'adm-zip';
import { importTestcases } from '../importTestcases';
import {
    getProblem,
    getProbSaveLocation,
    getTestcaseDataDirectory,
    readTestcaseField,
    saveProblem,
} from '../parser';
import { getSaveLocationPref } from '../preferences';
import { getJudgeViewProvider } from '../extension';
import { getLocalRunState } from '../localJudging';
import type { Problem } from '../types';

jest.mock('../preferences', () => ({ getSaveLocationPref: jest.fn() }));
jest.mock('../extension', () => ({ getJudgeViewProvider: jest.fn() }));
jest.mock('../localJudging', () => ({ getLocalRunState: jest.fn() }));
jest.mock(
    'vscode',
    () => ({
        window: {
            showQuickPick: jest.fn(),
            showOpenDialog: jest.fn(),
            withProgress: jest.fn(async (_options, task) => task()),
            showInformationMessage: jest.fn(),
            showErrorMessage: jest.fn(),
        },
        ProgressLocation: { Notification: 15 },
    }),
    { virtual: true },
);

describe('Native testcase data import', () => {
    let directory: string;
    let source: string;
    let problem: Problem;
    const view = {
        focus: jest.fn(async () => undefined),
        extensionToJudgeViewMessage: jest.fn(),
    };
    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(vscode.window.showQuickPick).mockImplementation(
            async (items) => (await items)[0],
        );
        directory = mkdtempSync(path.join(tmpdir(), 'excph-native-import-'));
        source = path.join(directory, 'main.cpp');
        writeFileSync(source, 'int main(){}');
        jest.mocked(getSaveLocationPref).mockReturnValue(directory);
        jest.mocked(getLocalRunState).mockReturnValue({ phase: 'idle' });
        jest.mocked(getJudgeViewProvider).mockReturnValue(
            view as unknown as ReturnType<typeof getJudgeViewProvider>,
        );
        Object.assign(vscode.window, {
            activeTextEditor: { document: { fileName: source } },
        });
        globalThis.logger = { warn: jest.fn(), error: jest.fn() };
        problem = {
            name: 'local',
            url: '',
            group: '',
            srcPath: source,
            interactive: false,
            memoryLimit: 256,
            timeLimit: 1000,
            tests: [{ id: 7, input: '1\n', output: '2\n' }],
        };
        saveProblem(source, problem);
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));
    const select = (...files: string[]) => {
        if (files.length === 1 && files[0].toLowerCase().endsWith('.zip')) {
            jest.mocked(vscode.window.showQuickPick).mockImplementationOnce(
                async (items) => (await items)[2],
            );
        }
        return jest
            .mocked(vscode.window.showOpenDialog)
            .mockResolvedValueOnce(
                files.map((fsPath) => ({ fsPath }) as vscode.Uri),
            );
    };
    const storedTests = () =>
        JSON.parse(readFileSync(getProbSaveLocation(source), 'utf8')).tests;

    test('infers the unknown input, copies raw files to the cache and only stores relative data paths', async () => {
        const input = path.join(directory, 'data.txt');
        const output = path.join(directory, 'result.o');
        const rawInput = Buffer.from([
            0xef, 0xbb, 0xbf, 0x31, 0x0d, 0x0a, 0xff,
        ]);
        writeFileSync(input, rawInput);
        writeFileSync(output, '2\r\n');
        select(output, input);
        await importTestcases(problem);
        const stored = storedTests();
        expect(stored).toHaveLength(2);
        expect(stored[1]).toMatchObject({ storage: 'file' });
        expect(stored[1].input).toBeUndefined();
        expect(stored[1].output).toBeUndefined();
        expect(path.isAbsolute(stored[1].inputFile)).toBe(false);
        expect(
            readFileSync(
                path.join(
                    getTestcaseDataDirectory(source),
                    stored[1].inputFile,
                ),
            ),
        ).toEqual(rawInput);
        expect(
            readFileSync(
                path.join(
                    getTestcaseDataDirectory(source),
                    stored[1].outputFile,
                ),
                'utf8',
            ),
        ).toBe('2\r\n');
        rmSync(input);
        rmSync(output);
        expect(getProblem(source)?.tests[1]).toMatchObject({
            input: '',
            output: '',
            inputFile: path.join(
                getTestcaseDataDirectory(source),
                stored[1].inputFile,
            ),
            outputFile: path.join(
                getTestcaseDataDirectory(source),
                stored[1].outputFile,
            ),
        });
        const messages = view.extensionToJudgeViewMessage.mock.calls;
        const presented = messages[messages.length - 1][0].problem.tests[1];
        expect(presented).toMatchObject({
            input: '',
            output: '',
            storage: 'file',
        });
        expect(presented.inputFile).toBe(
            getProblem(source)?.tests[1].inputFile,
        );
        expect(presented.outputFile).toBe(
            getProblem(source)?.tests[1].outputFile,
        );
        expect(readTestcaseField(source, presented, 'input')).toEqual(rawInput);
        expect(view.extensionToJudgeViewMessage).toHaveBeenCalledWith(
            expect.objectContaining({ command: 'new-problem' }),
        );
        expect(vscode.window.showOpenDialog).toHaveBeenCalledWith(
            expect.objectContaining({
                canSelectMany: true,
                canSelectFiles: true,
                canSelectFolders: false,
            }),
        );
    });

    test('imports multiple ZIP pairs in natural order into owned cache files', async () => {
        const archive = path.join(directory, 'data.zip');
        const zip = new AdmZip();
        zip.addFile('10.i', Buffer.from('10\r\n'));
        zip.addFile('10.o', Buffer.from('20\r\n'));
        zip.addFile('2.in', Buffer.from('2\n'));
        zip.addFile('2.ans', Buffer.from('4\n'));
        zip.writeZip(archive);
        select(archive);
        await importTestcases();
        expect(
            getProblem(source)?.tests.map((test) => ({
                input: readTestcaseField(source, test, 'input').toString(
                    'utf8',
                ),
                output: readTestcaseField(source, test, 'output').toString(
                    'utf8',
                ),
            })),
        ).toEqual([
            { input: '1\n', output: '2\n' },
            { input: '2\n', output: '4\n' },
            { input: '10\r\n', output: '20\r\n' },
        ]);
        expect(
            storedTests()
                .slice(1)
                .every(
                    (test: {
                        storage: string;
                        input?: string;
                        output?: string;
                    }) =>
                        test.storage === 'file' &&
                        test.input === undefined &&
                        test.output === undefined,
                ),
        ).toBe(true);
        expect(vscode.window.showOpenDialog).toHaveBeenCalledWith(
            expect.objectContaining({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: { ZIP: ['zip'] },
            }),
        );
    });

    test('keeps test edits saved while the chooser was open', async () => {
        const input = path.join(directory, '1.in');
        const output = path.join(directory, '1.out');
        writeFileSync(input, '3\n');
        writeFileSync(output, '6\n');
        jest.mocked(vscode.window.showOpenDialog).mockImplementationOnce(
            async () => {
                const edited = getProblem(source)!;
                edited.tests[0].input = 'edited\n';
                saveProblem(source, edited);
                return [input, output].map(
                    (fsPath) => ({ fsPath }) as vscode.Uri,
                );
            },
        );
        await importTestcases(problem);
        expect(getProblem(source)?.tests[0].input).toBe('edited\n');
        expect(getProblem(source)?.tests).toHaveLength(2);
    });

    test('uses a folder-only dialog and imports multiple pairs from the selected directory', async () => {
        const data = path.join(directory, 'data');
        mkdirSync(data);
        writeFileSync(path.join(data, '1.i'), '3\n');
        writeFileSync(path.join(data, '1.o'), '6\n');
        writeFileSync(path.join(data, '2.in'), '4\n');
        writeFileSync(path.join(data, '2.ans'), '8\n');
        jest.mocked(vscode.window.showQuickPick).mockImplementationOnce(
            async (items) => (await items)[1],
        );
        select(data);
        await importTestcases(problem);
        expect(getProblem(source)?.tests).toHaveLength(3);
        expect(vscode.window.showOpenDialog).toHaveBeenCalledWith(
            expect.objectContaining({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
            }),
        );
    });

    test('cancelling source selection does not open a file dialog', async () => {
        const before = readFileSync(getProbSaveLocation(source));
        jest.mocked(vscode.window.showQuickPick).mockResolvedValueOnce(
            undefined,
        );
        await importTestcases();
        expect(vscode.window.showOpenDialog).not.toHaveBeenCalled();
        expect(readFileSync(getProbSaveLocation(source))).toEqual(before);
    });

    test('cancelling or failing to classify does not append data', async () => {
        const before = readFileSync(getProbSaveLocation(source));
        jest.mocked(vscode.window.showOpenDialog).mockResolvedValueOnce(
            undefined,
        );
        await importTestcases();
        expect(readFileSync(getProbSaveLocation(source))).toEqual(before);
        const one = path.join(directory, 'first.txt');
        const two = path.join(directory, 'second.txt');
        writeFileSync(one, '1');
        writeFileSync(two, '2');
        select(one, two);
        await importTestcases();
        expect(readFileSync(getProbSaveLocation(source))).toEqual(before);
        expect(vscode.window.showErrorMessage).toHaveBeenCalled();
    });

    test('keeps edits made while progress is displayed', async () => {
        const input = path.join(directory, '1.in');
        const output = path.join(directory, '1.out');
        writeFileSync(input, '3\n');
        writeFileSync(output, '6\n');
        select(input, output);
        jest.mocked(vscode.window.withProgress).mockImplementationOnce(
            async (_options, task) => {
                const imported = await task(
                    { report: jest.fn() },
                    {} as vscode.CancellationToken,
                );
                const edited = getProblem(source)!;
                edited.tests[0].output = '8\n';
                saveProblem(source, edited);
                return imported;
            },
        );
        await importTestcases(problem);
        expect(getProblem(source)?.tests[0].output).toBe('8\n');
        expect(getProblem(source)?.tests).toHaveLength(2);
    });

    test('does not recreate a problem removed while progress is displayed', async () => {
        const input = path.join(directory, '1.in');
        const output = path.join(directory, '1.out');
        writeFileSync(input, '3\n');
        writeFileSync(output, '6\n');
        select(input, output);
        jest.mocked(vscode.window.withProgress).mockImplementationOnce(
            async (_options, task) => {
                const imported = await task(
                    { report: jest.fn() },
                    {} as vscode.CancellationToken,
                );
                rmSync(getProbSaveLocation(source));
                return imported;
            },
        );
        await importTestcases(problem);
        expect(getProblem(source)).toBeNull();
        expect(view.extensionToJudgeViewMessage).not.toHaveBeenCalled();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
            expect.stringContaining('题目已删除'),
        );
    });

    test('keeps pending cache files and latest edits when focusing flushes an old view autosave', async () => {
        const input = path.join(directory, '1.in');
        const output = path.join(directory, '1.out');
        writeFileSync(input, '3\n');
        writeFileSync(output, '6\n');
        select(input, output);
        view.focus.mockImplementationOnce(async () => {
            const edited = { ...problem, tests: [{ ...problem.tests[0], input: 'edited\n' }] };
            saveProblem(source, edited);
        });
        await importTestcases(problem);
        const saved = getProblem(source)!;
        expect(saved.tests).toHaveLength(2);
        expect(saved.tests[0].input).toBe('edited\n');
        expect(readTestcaseField(source, saved.tests[1], 'input').toString()).toBe('3\n');
        const presented = view.extensionToJudgeViewMessage.mock.calls.at(-1)![0].problem;
        expect(readTestcaseField(source, presented.tests[1], 'output').toString()).toBe('6\n');
    });

    test('does not commit if running starts while the view is focusing', async () => {
        const input = path.join(directory, '1.in');
        const output = path.join(directory, '1.out');
        writeFileSync(input, '3\n');
        writeFileSync(output, '6\n');
        select(input, output);
        view.focus.mockImplementationOnce(async () => {
            jest.mocked(getLocalRunState).mockReturnValue({
                phase: 'running', runId: 'run', srcPath: source, caseId: 7,
            });
        });
        await importTestcases(problem);
        expect(getProblem(source)?.tests).toHaveLength(1);
        expect(view.extensionToJudgeViewMessage).not.toHaveBeenCalled();
    });

    test('does not append cases if a run starts while progress is displayed', async () => {
        const input = path.join(directory, '1.in');
        const output = path.join(directory, '1.out');
        writeFileSync(input, '3\n');
        writeFileSync(output, '6\n');
        select(input, output);
        jest.mocked(vscode.window.withProgress).mockImplementationOnce(
            async (_options, task) => {
                const imported = await task(
                    { report: jest.fn() },
                    {} as vscode.CancellationToken,
                );
                jest.mocked(getLocalRunState).mockReturnValue({
                    phase: 'running',
                    runId: 'run',
                    srcPath: source,
                    caseId: 7,
                });
                return imported;
            },
        );
        await importTestcases(problem);
        expect(getProblem(source)?.tests).toHaveLength(1);
        expect(view.extensionToJudgeViewMessage).not.toHaveBeenCalled();
    });

    test('cannot open an import while a local run is active', async () => {
        jest.mocked(getLocalRunState).mockReturnValue({
            phase: 'running',
            runId: 'run',
            srcPath: source,
            caseId: 7,
        });
        await importTestcases(problem);
        expect(vscode.window.showOpenDialog).not.toHaveBeenCalled();
        expect(getProblem(source)?.tests).toHaveLength(1);
    });
});
