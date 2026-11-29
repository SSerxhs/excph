import * as vscode from 'vscode';
import path from 'path';
import http from 'http';
import { once } from 'events';
import fs from 'fs';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { handleNewProblem, getProblemFileName, setupCompanionServer } from '../companion';
import { getProblem, getProbSaveLocation, getTestcaseDataDirectory, saveProblem, TESTCASE_INLINE_LIMIT_BYTES } from '../parser';
import * as parser from '../parser';
import * as preferences from '../preferences';
import { getJudgeViewProvider } from '../extension';
import type { Problem } from '../types';
import { getLastTemplateImport } from '../sourceTemplate';

jest.mock('vscode', () => ({
    window: {
        showWarningMessage: jest.fn(), showInformationMessage: jest.fn(),
        showErrorMessage: jest.fn(), showQuickPick: jest.fn(), showTextDocument: jest.fn(),
    },
    workspace: { workspaceFolders: [], textDocuments: [], openTextDocument: jest.fn(), applyEdit: jest.fn() },
    WorkspaceEdit: class {
        contents = '';
        replace(_uri: unknown, _range: unknown, contents: string) { this.contents = contents; }
    },
    Range: class { constructor(public start: unknown, public end: unknown) {} },
    ViewColumn: { One: 1 },
}), { virtual: true });
jest.mock('../extension', () => ({ getJudgeViewProvider: jest.fn() }));
jest.mock('../preferences', () => ({
    getDefaultLanguagesPref: jest.fn(), getLanguageChoices: jest.fn(),
    getLanguageTemplateFileLocation: jest.fn(), getFileNameComposition: jest.fn(),
    getProblemIndexCase: jest.fn(), wordRegex: jest.fn(),
    doTemplateFileVariableReplacement: jest.fn(), getSaveLocationPref: jest.fn(),
}));
jest.mock('../utils', () => ({ randomId: (index: number) => index + 1 }));
jest.mock('../submission/SubmissionManager', () => ({
    SubmissionManager: class { handleHttp = async () => false; dispose() {} },
}));
jest.mock('../windows/WindowClient', () => ({
    WindowClient: class { start = async () => {}; dispose() {} },
}));
jest.mock('../windows/WindowBroker', () => ({ isLocalCompanionRequest: () => true }));
jest.mock('../windows/UserServiceState', () => ({ UserServiceState: class {} }));

const task = (): Problem => ({
    name: 'A. Watermelon', url: 'https://codeforces.com/contest/4/problem/A',
    group: 'Codeforces', srcPath: '', timeLimit: 1000, memoryLimit: 256, interactive: false,
    tests: [{ id: 99, input: '8\n', output: 'YES\n' }],
});

describe('problem import overwrite confirmation', () => {
    let directory: string;
    let source: string;
    let template: string;
    let buffer: string;
    let document: vscode.TextDocument;
    const notify = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        directory = mkdtempSync(path.join(tmpdir(), 'excph-import-'));
        template = path.join(directory, 'template.cpp');
        writeFileSync(template, '// $name$\nint main() {}\n');
        jest.mocked(preferences.getDefaultLanguagesPref).mockReturnValue([{ language: 'cpp', template }]);
        jest.mocked(preferences.getLanguageChoices).mockReturnValue(['cpp']);
        jest.mocked(preferences.getLanguageTemplateFileLocation).mockReturnValue(template);
        jest.mocked(preferences.getFileNameComposition).mockReturnValue('contest-index');
        jest.mocked(preferences.getProblemIndexCase).mockReturnValue('preserve');
        jest.mocked(preferences.wordRegex).mockReturnValue('[\\p{L}\\p{N}]+');
        jest.mocked(preferences.doTemplateFileVariableReplacement).mockReturnValue(true);
        jest.mocked(preferences.getSaveLocationPref).mockReturnValue('');
        (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: directory } }];
        (vscode.workspace as any).textDocuments = [];
        source = path.join(directory, getProblemFileName(task(), 'cpp'));
        buffer = 'unsaved user edits';
        document = {
            uri: { fsPath: source }, getText: () => buffer, positionAt: (offset: number) => offset,
            save: jest.fn(async () => { writeFileSync(source, buffer); return true; }),
        } as unknown as vscode.TextDocument;
        jest.mocked(vscode.workspace.openTextDocument).mockImplementation(async () => document);
        jest.mocked(vscode.workspace.applyEdit).mockImplementation(async (edit) => {
            buffer = (edit as any).contents;
            return true;
        });
        jest.mocked(vscode.window.showTextDocument).mockResolvedValue({} as vscode.TextEditor);
        jest.mocked(getJudgeViewProvider).mockReturnValue({ extensionToJudgeViewMessage: notify } as any);
        globalThis.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    });

    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    const existing = () => {
        writeFileSync(source, 'saved user source');
        saveProblem(source, { ...task(), srcPath: source, tests: [{ id: 7, input: 'old input', output: 'old output' }] });
        return readFileSync(getProbSaveLocation(source), 'utf8');
    };

    test.each([{ title: '取消' }, undefined])('cancel or dismiss keeps source, unsaved edits and metadata: %p', async (choice) => {
        const metadata = existing();
        jest.mocked(vscode.window.showWarningMessage).mockResolvedValue(choice as any);
        await handleNewProblem(task());
        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
            expect.stringContaining(path.basename(source)),
            { modal: true, detail: '覆盖将替换源码和题目测试点。' },
            { title: '覆盖' }, { title: '取消', isCloseAffordance: true },
        );
        expect(readFileSync(source, 'utf8')).toBe('saved user source');
        expect(buffer).toBe('unsaved user edits');
        expect(readFileSync(getProbSaveLocation(source), 'utf8')).toBe(metadata);
        expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
    });

    test('confirmed overwrite replaces disk and open buffer with the template and imports new samples', async () => {
        existing();
        jest.mocked(vscode.window.showWarningMessage).mockResolvedValue({ title: '覆盖' } as any);
        await handleNewProblem(task());
        expect(buffer).toBe('// A. Watermelon\nint main() {}\n');
        expect(readFileSync(source, 'utf8')).toBe(buffer);
        expect(document.save).toHaveBeenCalledTimes(1);
        expect(getProblem(source)?.tests).toEqual([{ id: 1, input: '8\n', output: 'YES\n', storage: 'inline' }]);
        expect(vscode.window.showTextDocument).toHaveBeenCalledWith(document, vscode.ViewColumn.One);
        expect(notify).toHaveBeenLastCalledWith({ command: 'new-problem', problem: expect.objectContaining({ srcPath: source }) });
    });

    test('new filename creates the template without a confirmation', async () => {
        buffer = '';
        jest.mocked(vscode.workspace.openTextDocument).mockImplementation(async () => {
            buffer = readFileSync(source, 'utf8');
            return document;
        });
        await handleNewProblem(task());
        expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
        expect(readFileSync(source, 'utf8')).toBe('// A. Watermelon\nint main() {}\n');
        expect(getProblem(source)?.tests[0].input).toBe('8\n');
    });

    test('first import sends only saved file paths for oversized samples without reading cache bodies', async () => {
        jest.mocked(vscode.workspace.openTextDocument).mockImplementation(async () => {
            buffer = readFileSync(source, 'utf8');
            return document;
        });
        const problem = task();
        const input = 'x'.repeat(TESTCASE_INLINE_LIMIT_BYTES + 1);
        problem.tests[0].input = input;
        problem.tests[0].sampleGroups = {
            input: { text: input, groups: [0] },
            output: { text: problem.tests[0].output, groups: [0] },
        };
        const read = jest.spyOn(fs, 'readFileSync');
        try {
            await handleNewProblem(problem);
            expect(
                read.mock.calls.some(([file]) => String(file).startsWith(
                    `${getTestcaseDataDirectory(source)}${path.sep}`,
                )),
            ).toBe(false);
        } finally {
            read.mockRestore();
        }
        const sent = notify.mock.calls.filter(([message]) => message.problem);
        expect(sent).toHaveLength(1);
        const savedProblem = getProblem(source)!;
        expect(sent[0][0]).toEqual({ command: 'new-problem', problem: savedProblem });
        expect(savedProblem.tests[0]).toEqual({
            id: 1, input: '', output: '', storage: 'file',
            inputFile: path.join(getTestcaseDataDirectory(source), '1.in'),
            outputFile: path.join(getTestcaseDataDirectory(source), '1.out'),
        });
        expect(readFileSync(savedProblem.tests[0].inputFile!)).toEqual(Buffer.from(input));
        expect(readFileSync(savedProblem.tests[0].outputFile!)).toEqual(Buffer.from('YES\n'));
    });

    test('an unreadable saved problem fails import before sending its original samples', async () => {
        jest.mocked(vscode.workspace.openTextDocument).mockImplementation(async () => {
            buffer = readFileSync(source, 'utf8');
            return document;
        });
        const load = jest.spyOn(parser, 'getProblem').mockReturnValue(null);
        try {
            await expect(handleNewProblem(task())).rejects.toThrow('无法读取已保存的题目测试点');
            expect(notify).not.toHaveBeenCalled();
            expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
            expect(getLastTemplateImport()?.result).toBe('failed');
        } finally {
            load.mockRestore();
        }
        expect(existsSync(getProbSaveLocation(source))).toBe(true);
    });

    test('leaving the template unset still creates a blank source intentionally', async () => {
        jest.mocked(preferences.getLanguageTemplateFileLocation).mockReturnValue(null);
        jest.mocked(vscode.workspace.openTextDocument).mockImplementation(async () => {
            buffer = readFileSync(source, 'utf8');
            return document;
        });
        await handleNewProblem(task());
        expect(readFileSync(source, 'utf8')).toBe('');
        expect(getLastTemplateImport()).toMatchObject({
            result: 'imported',
            template: { status: 'unconfigured', location: null },
            editorCharacters: 0,
        });
    });

    test('missing template leaves the existing source and metadata intact after confirmation', async () => {
        const metadata = existing();
        jest.mocked(vscode.window.showWarningMessage).mockResolvedValue({ title: '覆盖' } as any);
        jest.mocked(preferences.getLanguageTemplateFileLocation).mockReturnValue(path.join(directory, 'missing.cpp'));
        await expect(handleNewProblem(task())).rejects.toThrow('无法读取模板文件');
        expect(readFileSync(source, 'utf8')).toBe('saved user source');
        expect(readFileSync(getProbSaveLocation(source), 'utf8')).toBe(metadata);
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
        expect(globalThis.logger.error).toHaveBeenCalled();
    });

    test('missing template does not create an empty source or report a successful import', async () => {
        jest.mocked(preferences.getLanguageTemplateFileLocation)
            .mockReturnValue(path.join(directory, 'missing.cpp'));
        await expect(handleNewProblem(task())).rejects.toThrow('ENOENT');
        expect(existsSync(source)).toBe(false);
        expect(existsSync(getProbSaveLocation(source))).toBe(false);
        expect(notify).not.toHaveBeenCalled();
        expect(getLastTemplateImport()).toMatchObject({
            result: 'failed',
            language: 'cpp',
            template: { status: 'unavailable', errorCode: 'ENOENT' },
        });
    });

    test('the browser receives a failed HTTP response when a template cannot be read', async () => {
        jest.mocked(preferences.getLanguageTemplateFileLocation)
            .mockReturnValue(path.join(directory, 'missing.cpp'));
        const service = setupCompanionServer({
            subscriptions: [],
        } as unknown as vscode.ExtensionContext);
        expect(service).toBeDefined();
        const server = service!.server;
        try {
            await once(server, 'listening');
            const address = server.address();
            if (!address || typeof address === 'string') throw new Error('Missing test listener');
            const response = await new Promise<{ status?: number; body: unknown }>((resolve, reject) => {
                const request = http.request({
                    hostname: '127.0.0.1', port: address.port, path: '/',
                    method: 'POST', agent: false,
                }, (response) => {
                    const chunks: Buffer[] = [];
                    response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
                    response.on('error', reject);
                    response.on('end', () => resolve({
                        status: response.statusCode,
                        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
                    }));
                });
                request.on('error', reject);
                request.end(JSON.stringify(task()));
            });
            expect(response).toEqual({ status: 500, body: { error: 'import_failed' } });
            expect(existsSync(source)).toBe(false);
            expect(notify).not.toHaveBeenCalled();
            expect(vscode.window.showErrorMessage)
                .toHaveBeenCalledWith(expect.stringContaining('无法读取模板文件'));
        } finally {
            await new Promise<void>((resolve, reject) => server.close(
                (error) => error ? reject(error) : resolve(),
            ));
        }
    });

    test.each(['', ' \r\n\t\uFEFF'])('empty template is rejected before replacing source: %p', async (contents) => {
        const metadata = existing();
        writeFileSync(template, contents);
        jest.mocked(vscode.window.showWarningMessage).mockResolvedValue({ title: '覆盖' } as any);
        await expect(handleNewProblem(task())).rejects.toThrow('模板文件为空');
        expect(readFileSync(source, 'utf8')).toBe('saved user source');
        expect(readFileSync(getProbSaveLocation(source), 'utf8')).toBe(metadata);
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
        expect(getLastTemplateImport()?.template).toMatchObject({
            status: 'empty', bytes: Buffer.byteLength(contents),
        });
    });

    test('deleting a source and importing again reads the template again', async () => {
        jest.mocked(vscode.workspace.openTextDocument).mockImplementation(async () => {
            buffer = readFileSync(source, 'utf8');
            return document;
        });
        await handleNewProblem(task());
        unlinkSync(source);
        const updated = '// Updated template\nint main() { return 0; }\n';
        writeFileSync(template, updated);
        await handleNewProblem(task());
        expect(readFileSync(source, 'utf8')).toBe(updated);
        expect(buffer).toBe(updated);
        expect(getLastTemplateImport()).toMatchObject({
            result: 'imported',
            sourceExisted: false,
            editorCharacters: updated.length,
            template: { status: 'ready', bytes: Buffer.byteLength(updated) },
        });
        expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    });

    test('reimporting a deleted source updates its still-open editor after confirmation', async () => {
        existing();
        unlinkSync(source);
        buffer = '';
        (vscode.workspace as any).textDocuments = [document];
        jest.mocked(vscode.window.showWarningMessage).mockResolvedValue({ title: '覆盖' } as any);
        await handleNewProblem(task());
        expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
        expect(buffer).toBe('// A. Watermelon\nint main() {}\n');
        expect(readFileSync(source, 'utf8')).toBe(buffer);
        expect(document.save).toHaveBeenCalledTimes(1);
        expect(getLastTemplateImport()).toMatchObject({
            result: 'imported', editorCharacters: buffer.length,
        });
    });

    test('failed editor replacement leaves source and metadata intact', async () => {
        const metadata = existing();
        jest.mocked(vscode.window.showWarningMessage).mockResolvedValue({ title: '覆盖' } as any);
        jest.mocked(vscode.workspace.applyEdit).mockResolvedValue(false);
        await handleNewProblem(task());
        expect(readFileSync(source, 'utf8')).toBe('saved user source');
        expect(readFileSync(getProbSaveLocation(source), 'utf8')).toBe(metadata);
        expect(document.save).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
    });

    test('failed source save does not replace the saved problem or open a new judge', async () => {
        const metadata = existing();
        jest.mocked(vscode.window.showWarningMessage).mockResolvedValue({ title: '覆盖' } as any);
        jest.mocked(document.save).mockResolvedValue(false);
        await handleNewProblem(task());
        expect(readFileSync(source, 'utf8')).toBe('saved user source');
        expect(readFileSync(getProbSaveLocation(source), 'utf8')).toBe(metadata);
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(`无法覆盖文件：${source}`);
        expect(notify).not.toHaveBeenCalled();
    });
});
