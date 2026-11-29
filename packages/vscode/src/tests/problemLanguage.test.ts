import * as vscode from 'vscode';
import fs from 'fs';
import path from 'path';
import { tmpdir } from 'os';
import { getJudgeViewProvider } from '../extension';
import { getLocalRunState } from '../localJudging';
import { getLanguageProfiles, StoredLanguageProfile } from '../languageSettingsStore';
import { getLanguageChoices, getSaveLocationPref } from '../preferences';
import { getLanguage } from '../utils';
import { switchProblemLanguage } from '../problemLanguage';
import {
    getProblem, getProbSaveLocation, getTestcaseDataDirectory, saveProblem,
} from '../parser';
import type { Problem } from '../types';

jest.mock('vscode', () => ({
    window: { showQuickPick: jest.fn(), showTextDocument: jest.fn() },
    workspace: { textDocuments: [], openTextDocument: jest.fn() },
    Range: class { constructor(public start: unknown, public end: unknown) {} },
    Selection: class { constructor(public anchor: unknown, public active: unknown) {} },
    ViewColumn: { One: 1 }, TextEditorRevealType: { InCenter: 1 },
}), { virtual: true });
jest.mock('../extension', () => ({ getJudgeViewProvider: jest.fn() }));
jest.mock('../localJudging', () => ({ getLocalRunState: jest.fn() }));
jest.mock('../languageSettingsStore', () => ({ getLanguageProfiles: jest.fn() }));
jest.mock('../preferences', () => ({
    getLanguageChoices: jest.fn(() => [
        'cpp', 'python', 'rust', 'c', 'js', 'java', 'ruby', 'csharp', 'go', 'haskell',
    ]),
    getSaveLocationPref: jest.fn(() => ''),
}));
jest.mock('../utils', () => ({ getLanguage: jest.fn() }));

type Draft = {
    uri: { scheme: string; fsPath: string };
    text: string;
    getText: () => string;
    positionAt: (offset: number) => { line: number; character: number };
    save: jest.Mock;
};
type LanguageItem = { id: string; label: string; description?: string };

describe('switching one problem between language sources', () => {
    let directory: string;
    let source: string;
    let problem: Problem;
    let profiles: Record<string, StoredLanguageProfile>;
    let drafts: Draft[];
    let sourceDraft: Draft;
    let view: { problemPath: string; extensionToJudgeViewMessage: jest.Mock };

    const addDraft = (file: string, text: string): Draft => {
        const draft: Draft = {
            uri: { scheme: 'file', fsPath: file }, text,
            getText: () => draft.text,
            positionAt: (offset) => ({ line: 0, character: offset }),
            save: jest.fn(),
        };
        drafts.push(draft);
        return draft;
    };
    const choose = (id?: string) => {
        jest.mocked(vscode.window.showQuickPick).mockImplementation((async (items: LanguageItem[]) =>
            items.find((item) => item.id === id)) as never);
    };
    const loadSource = () => { problem = getProblem(source)!; };
    const renameSource = (stem: string) => {
        const renamed = path.join(directory, `${stem}.cpp`);
        fs.renameSync(source, renamed);
        source = renamed;
        sourceDraft.uri.fsPath = source;
        problem = { ...problem, srcPath: source };
        saveProblem(source, problem);
        loadSource();
        view.problemPath = source;
    };
    const prepareFileSample = () => {
        const input = Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0, 0x0d, 0x0a]);
        const output = Buffer.from([0xc3, 0x28, 0x00, 0xfe]);
        problem.tests = [{ id: 7, input: '', output: '', storage: 'file' }];
        saveProblem(source, problem, new Map([[7, { input, output }]]));
        loadSource();
        return { input, output, original: problem.tests[0] };
    };

    beforeEach(() => {
        jest.clearAllMocks();
        directory = fs.mkdtempSync(path.join(tmpdir(), 'excph-language-'));
        source = path.join(directory, 'main.cpp');
        fs.writeFileSync(source, 'saved C++ source');
        drafts = [];
        (vscode.workspace as unknown as { textDocuments: Draft[] }).textDocuments = drafts;
        sourceDraft = addDraft(source, 'unsaved C++ source');
        view = {
            problemPath: source,
            extensionToJudgeViewMessage: jest.fn(async (message: { problem: Problem }) => {
                view.problemPath = message.problem.srcPath;
            }),
        };
        jest.mocked(getJudgeViewProvider).mockReturnValue(view as never);
        jest.mocked(getLocalRunState).mockReturnValue({ phase: 'idle' });
        jest.mocked(getSaveLocationPref).mockReturnValue('');
        profiles = {};
        for (const id of getLanguageChoices())
            profiles[id] = { enabled: false, template: '', command: id, args: '' };
        jest.mocked(getLanguageProfiles).mockImplementation(() => profiles);
        jest.mocked(getLanguage).mockImplementation((file) => ({
            name: ({ py: 'python', cc: 'cpp', cxx: 'cpp', hs: 'hs' } as Record<string, string>)[
                path.extname(file).slice(1)
            ] || path.extname(file).slice(1),
            compiler: '', args: [], skipCompile: true,
        }) as ReturnType<typeof getLanguage>);
        jest.mocked(vscode.workspace.openTextDocument).mockImplementation((async (file: string) =>
            addDraft(file, fs.readFileSync(file, 'utf8'))) as never);
        jest.mocked(vscode.window.showTextDocument).mockImplementation((async (draft: Draft) => ({
            edit: async (callback: (edit: vscode.TextEditorEdit) => void) => {
                callback({ delete: (range: vscode.Range) => {
                    draft.text = draft.text.slice(0, range.start.character) + draft.text.slice(range.end.character);
                } } as vscode.TextEditorEdit);
                return true;
            },
            selection: undefined, revealRange: jest.fn(),
        })) as never);
        globalThis.logger = { warn: jest.fn(), error: jest.fn() };
        problem = {
            name: 'Language fixture', url: 'https://example.invalid/problem/1',
            interactive: false, memoryLimit: 256, timeLimit: 1000, localTimeLimitMs: 750,
            group: 'Fixtures', srcPath: source, importRevision: 'source-revision',
            tests: [{ id: 7, input: '1\n', output: '2\n' }],
            customCheckerPath: 'checker.cpp', outputFormat: 'tokens', checkerManuallySelected: true,
            batch: { id: 'fixture-batch', size: 2 }, testType: 'multiNumber',
            input: { type: 'stdin' }, output: { type: 'stdout' },
            languages: { java: { mainClass: 'Main', taskClass: 'Task' } },
            cph: {
                schemaVersion: 1, oj: 'hydro', problemId: '1', contestId: 'alpha',
                canonicalUrl: 'https://example.invalid/d/alpha/p/1',
                sourceUrl: 'https://example.invalid/d/alpha/p/1',
                parser: 'fixture', parsedAt: '2026-01-01T00:00:00Z',
            },
        };
        saveProblem(source, problem);
        loadSource();
    });

    afterEach(async () => {
        jest.restoreAllMocks();
        await fs.promises.rm(directory, { recursive: true });
    });

    test('all ten languages remain selectable when disabled and preserve the complete problem metadata', async () => {
        choose('python');
        await switchProblemLanguage(problem);
        const [items, options] = jest.mocked(vscode.window.showQuickPick).mock.calls[0];
        expect(items).toHaveLength(10);
        expect((items as LanguageItem[]).find((item) => item.id === 'cpp')).toMatchObject({
            label: 'C++', description: '当前',
        });
        expect(options).toMatchObject({ placeHolder: '切换语言' });
        const target = path.join(directory, 'main.py');
        expect(getProblem(target)).toEqual({ ...problem, srcPath: target, importRevision: expect.any(String) });
        expect(getProblem(target)?.importRevision).not.toBe(problem.importRevision);
        expect(fs.readFileSync(target, 'utf8')).toBe('');
        expect(Object.values(profiles).every((profile) => profile.enabled === false)).toBe(true);
        expect(fs.readFileSync(source, 'utf8')).toBe('saved C++ source');
        expect(sourceDraft.text).toBe('unsaved C++ source');
        expect(sourceDraft.save).not.toHaveBeenCalled();
        expect(view.problemPath).toBe(target);
    });

    test('disabled Java uses its configured template, basename and cursor without touching the old source', async () => {
        const template = path.join(directory, 'java-template.txt');
        fs.writeFileSync(template, 'class CLASS_NAME { $CURSOR_PLACEHOLDER }');
        profiles.java.template = template;
        const metadata = fs.readFileSync(getProbSaveLocation(source));
        choose('java');
        await switchProblemLanguage(problem);
        const target = path.join(directory, 'main.java');
        expect(fs.readFileSync(target, 'utf8')).toBe('class main { $CURSOR_PLACEHOLDER }');
        const draft = drafts.find((item) => item.uri.fsPath === target)!;
        expect(draft.text).toBe('class main {  }');
        expect(draft.save).not.toHaveBeenCalled();
        const editor = await jest.mocked(vscode.window.showTextDocument).mock.results[0].value;
        expect(editor.selection.anchor.character).toBe('class main { '.length);
        expect(fs.readFileSync(getProbSaveLocation(source))).toEqual(metadata);
        expect(fs.readFileSync(source, 'utf8')).toBe('saved C++ source');
        expect(sourceDraft.text).toBe('unsaved C++ source');
    });

    test.each([undefined, 'cpp'])('cancel/current selection %s does not create a target', async (selection) => {
        const metadata = fs.readFileSync(getProbSaveLocation(source));
        const files = fs.readdirSync(directory).sort();
        profiles.python.template = path.join(directory, 'missing-template');
        choose(selection);
        await switchProblemLanguage(problem);
        expect(fs.readdirSync(directory).sort()).toEqual(files);
        expect(fs.readFileSync(getProbSaveLocation(source))).toEqual(metadata);
        expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
        expect(view.extensionToJudgeViewMessage).not.toHaveBeenCalled();
    });

    test('an existing unassociated source and its unsaved buffer are reused even with an unavailable template', async () => {
        const target = path.join(directory, 'main.py');
        fs.writeFileSync(target, 'saved Python source');
        const draft = addDraft(target, 'unsaved Python source');
        profiles.python.template = path.join(directory, 'missing-template');
        choose('python');
        await switchProblemLanguage(problem);
        expect(fs.readFileSync(target, 'utf8')).toBe('saved Python source');
        expect(draft.text).toBe('unsaved Python source');
        expect(draft.save).not.toHaveBeenCalled();
        expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
        expect(vscode.window.showTextDocument).toHaveBeenCalledWith(draft, vscode.ViewColumn.One);
        expect(getProblem(target)?.tests).toEqual(problem.tests);
    });

    test('an already associated source keeps its own samples and metadata', async () => {
        const target = path.join(directory, 'main.py');
        fs.writeFileSync(target, 'saved Python source');
        const draft = addDraft(target, 'unsaved Python source');
        saveProblem(target, {
            ...problem, srcPath: target, importRevision: 'target-revision', name: 'target name',
            localTimeLimitMs: 1250, tests: [{ id: 91, input: 'own input', output: 'own output' }],
        });
        const targetProblem = getProblem(target)!;
        const metadata = fs.readFileSync(getProbSaveLocation(target));
        choose('python');
        await switchProblemLanguage(problem);
        expect(fs.readFileSync(getProbSaveLocation(target))).toEqual(metadata);
        expect(getProblem(target)).toEqual(targetProblem);
        expect(draft.text).toBe('unsaved Python source');
        expect(view.extensionToJudgeViewMessage).toHaveBeenCalledWith({ command: 'new-problem', problem: targetProblem });
    });

    test.each([
        'https://example.invalid/d/beta/p/1',
        'https://other.invalid/d/alpha/p/1',
    ])('same Hydro id at %s is treated as a different problem', async (canonicalUrl) => {
        const target = path.join(directory, 'main.py');
        fs.writeFileSync(target, 'another problem source');
        saveProblem(target, {
            ...problem, srcPath: target, cph: { ...problem.cph!, canonicalUrl },
        });
        const metadata = fs.readFileSync(getProbSaveLocation(target));
        choose('python');
        await expect(switchProblemLanguage(problem)).rejects.toThrow('已关联其他题目');
        expect(fs.readFileSync(getProbSaveLocation(target))).toEqual(metadata);
        expect(fs.readFileSync(target, 'utf8')).toBe('another problem source');
        expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
    });

    test('editing samples then immediately switching preserves those edits when switching back', async () => {
        problem.tests[0].input = 'latest input before debounce';
        problem.tests.push({ id: 8, input: 'new input', output: 'new output' });
        const edited = problem.tests.map((item) => ({ ...item }));
        choose('python');
        await switchProblemLanguage(problem);
        expect(getProblem(source)?.tests).toEqual(edited.map((item) => ({ ...item, storage: 'inline' })));
        const pythonProblem = getProblem(path.join(directory, 'main.py'))!;
        choose('cpp');
        await switchProblemLanguage(pythonProblem);
        expect(view.problemPath).toBe(source);
        expect(getProblem(source)?.tests).toEqual(edited.map((item) => ({ ...item, storage: 'inline' })));
        expect(sourceDraft.text).toBe('unsaved C++ source');
    });

    test('C++ reuses an existing same-problem .cc source', async () => {
        source = path.join(directory, 'alias.py');
        fs.writeFileSync(source, 'Python alias source');
        problem = { ...problem, srcPath: source };
        saveProblem(source, problem);
        loadSource();
        view.problemPath = source;
        const target = path.join(directory, 'alias.cc');
        fs.writeFileSync(target, 'existing .cc source');
        saveProblem(target, { ...problem, srcPath: target });
        choose('cpp');
        await switchProblemLanguage(problem);
        expect(view.problemPath).toBe(target);
        expect(fs.existsSync(path.join(directory, 'alias.cpp'))).toBe(false);
        expect(fs.readFileSync(target, 'utf8')).toBe('existing .cc source');
    });

    test('binary file samples are copied asynchronously into independent owned caches without reading their bodies', async () => {
        const { input, output, original } = prepareFileSample();
        const metadata = fs.readFileSync(getProbSaveLocation(source));
        const readSync = jest.spyOn(fs, 'readFileSync');
        const readAsync = jest.spyOn(fs.promises, 'readFile');
        const copy = jest.spyOn(fs.promises, 'copyFile');
        choose('python');
        await switchProblemLanguage(problem);
        const target = path.join(directory, 'main.py');
        const switched = getProblem(target)!;
        expect(copy).toHaveBeenCalledTimes(2);
        expect(copy.mock.calls.every((call) => call[2] === fs.constants.COPYFILE_EXCL)).toBe(true);
        expect([...readSync.mock.calls, ...readAsync.mock.calls].some(([file]) => /\.(in|out)$/.test(String(file)))).toBe(false);
        readSync.mockRestore();
        readAsync.mockRestore();
        expect(switched.tests[0].input).toBe('');
        expect(switched.tests[0].output).toBe('');
        expect(path.dirname(switched.tests[0].inputFile!)).toBe(getTestcaseDataDirectory(target));
        expect(switched.tests[0].inputFile).not.toBe(original.inputFile);
        expect(fs.readFileSync(switched.tests[0].inputFile!)).toEqual(input);
        expect(fs.readFileSync(switched.tests[0].outputFile!)).toEqual(output);
        expect(fs.readFileSync(original.inputFile!)).toEqual(input);
        expect(fs.readFileSync(original.outputFile!)).toEqual(output);
        expect(fs.readFileSync(getProbSaveLocation(source))).toEqual(metadata);
        const stored = JSON.parse(fs.readFileSync(getProbSaveLocation(target), 'utf8'));
        expect(stored.tests[0].inputFile).toMatch(/^\d+\.in$/);
        expect(stored.tests[0].outputFile).toMatch(/^\d+\.out$/);
    });

    test.each(['running', 'changed-view', 'stale-revision'])('rejects %s before prompting or saving stale data', async (reason) => {
        const metadata = fs.readFileSync(getProbSaveLocation(source));
        if (reason === 'running') jest.mocked(getLocalRunState).mockReturnValue({ phase: 'running' } as never);
        if (reason === 'changed-view') view.problemPath = path.join(directory, 'other.cpp');
        if (reason === 'stale-revision') problem.importRevision = 'stale';
        await expect(switchProblemLanguage(problem)).rejects.toThrow(reason === 'running' ? '停止运行' : '题目已变更');
        expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
        expect(fs.readFileSync(getProbSaveLocation(source))).toEqual(metadata);
    });

    test.each(['running', 'changed-view', 'stale-revision'])('rechecks %s after the language picker resolves', async (reason) => {
        jest.mocked(vscode.window.showQuickPick).mockImplementation((async (items: LanguageItem[]) => {
            if (reason === 'running') jest.mocked(getLocalRunState).mockReturnValue({ phase: 'running' } as never);
            if (reason === 'changed-view') view.problemPath = path.join(directory, 'other.cpp');
            if (reason === 'stale-revision') saveProblem(source, { ...problem, importRevision: 'native-import' });
            return items.find((item) => item.id === 'python');
        }) as never);
        await expect(switchProblemLanguage(problem)).rejects.toThrow(reason === 'running' ? '停止运行' : '题目已变更');
        expect(fs.existsSync(path.join(directory, 'main.py'))).toBe(false);
        expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
        if (reason === 'stale-revision') expect(getProblem(source)?.importRevision).toBe('native-import');
    });

    test('duplicate clicks share one picker and release the lock after cancellation', async () => {
        let cancel!: (value: undefined) => void;
        jest.mocked(vscode.window.showQuickPick).mockImplementation((() =>
            new Promise((resolve) => { cancel = resolve; })) as never);
        const first = switchProblemLanguage(problem);
        await switchProblemLanguage(problem);
        expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(1);
        cancel(undefined);
        await first;
        choose();
        await switchProblemLanguage(problem);
        expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(2);
    });

    test.each(['missing', 'empty'])('an %s template fails without creating target files', async (kind) => {
        profiles.python.template = path.join(directory, 'template.txt');
        if (kind === 'empty') fs.writeFileSync(profiles.python.template, '  \n');
        choose('python');
        await expect(switchProblemLanguage(problem)).rejects.toThrow('无法使用该语言模板');
        const target = path.join(directory, 'main.py');
        expect(fs.existsSync(target)).toBe(false);
        expect(fs.existsSync(getProbSaveLocation(target))).toBe(false);
    });

    test('native import during copy preserves its new revision, retains old source files, and removes only uncommitted target copies', async () => {
        const { input, output, original } = prepareFileSample();
        const target = path.join(directory, 'main.py');
        const copyFile = fs.promises.copyFile.bind(fs.promises);
        jest.spyOn(fs.promises, 'copyFile').mockImplementation(async (from, to, mode) => {
            saveProblem(source, { ...problem, importRevision: 'native-import', tests: [] });
            expect(fs.existsSync(original.inputFile!)).toBe(true);
            expect(fs.existsSync(original.outputFile!)).toBe(true);
            await copyFile(from, to, mode);
        });
        choose('python');
        await expect(switchProblemLanguage(problem)).rejects.toThrow('题目已变更');
        expect(getProblem(source)?.importRevision).toBe('native-import');
        expect(getProblem(source)?.tests).toEqual([]);
        expect(fs.readFileSync(original.inputFile!)).toEqual(input);
        expect(fs.readFileSync(original.outputFile!)).toEqual(output);
        expect(fs.existsSync(target)).toBe(false);
        expect(fs.existsSync(getProbSaveLocation(target))).toBe(false);
        expect(fs.existsSync(getTestcaseDataDirectory(target))).toBe(false);
        // Retentions were released; a subsequent owner save can clean old samples.
        saveProblem(source, getProblem(source)!);
        expect(fs.existsSync(original.inputFile!)).toBe(false);
        expect(fs.existsSync(original.outputFile!)).toBe(false);
    });

    test.each([
        ['open', 'target-import'], ['open', 'third-problem'],
        ['cursor', 'target-import'], ['cursor', 'third-problem'],
    ])('changing %s/%s while opening the editor cannot send an obsolete problem snapshot', async (phase, change) => {
        const language = phase === 'cursor' ? 'java' : 'python';
        const target = path.join(directory, phase === 'cursor' ? 'main.java' : 'main.py');
        if (phase === 'cursor') {
            profiles.java.template = path.join(directory, 'java-template.txt');
            fs.writeFileSync(profiles.java.template, 'class CLASS_NAME { $CURSOR_PLACEHOLDER }');
        }
        const mutate = () => {
            if (change === 'target-import')
                saveProblem(target, { ...getProblem(target)!, importRevision: 'new-target-import', tests: [] });
            else view.problemPath = path.join(directory, 'third.cpp');
        };
        jest.mocked(vscode.window.showTextDocument).mockImplementation((async () => {
            view.problemPath = target; // Normal editor activation updates the view.
            if (phase === 'open') mutate();
            return {
                edit: async () => { mutate(); return true; },
                selection: undefined, revealRange: jest.fn(),
            };
        }) as never);
        choose(language);
        await expect(switchProblemLanguage(problem)).rejects.toThrow('题目已变更');
        expect(view.extensionToJudgeViewMessage).not.toHaveBeenCalled();
        if (change === 'target-import') {
            expect(getProblem(target)?.importRevision).toBe('new-target-import');
            expect(getProblem(target)?.tests).toEqual([]);
        } else expect(view.problemPath).toBe(path.join(directory, 'third.cpp'));
        expect(fs.readFileSync(source, 'utf8')).toBe('saved C++ source');
        expect(sourceDraft.text).toBe('unsaved C++ source');
    });

    test.each([
        ['4A', 'Problem4A'], ['4A_name', 'Problem4A_name'],
        ['class', 'Problemclass'], ['123', 'Problem123'],
        ['4A-name', 'Problem4A_name'], ['²name', '_name'],
    ])('Java legalizes %s to %s and switches back through the original basename', async (originalStem, javaStem) => {
        renameSource(originalStem);
        const metadata = fs.readFileSync(getProbSaveLocation(source));
        profiles.java.template = path.join(directory, 'java-template.txt');
        fs.writeFileSync(profiles.java.template, 'public class CLASS_NAME {}');
        choose('java');
        await switchProblemLanguage(problem);
        const javaSource = path.join(directory, `${javaStem}.java`);
        expect(fs.readFileSync(javaSource, 'utf8')).toBe(`public class ${javaStem} {}`);
        const javaProblem = getProblem(javaSource)!;
        expect(javaProblem.languageSourceStem).toBe(originalStem);
        expect(fs.readFileSync(getProbSaveLocation(source))).toEqual(metadata);

        choose('python');
        await switchProblemLanguage(javaProblem);
        const pythonSource = path.join(directory, `${originalStem}.py`);
        expect(view.problemPath).toBe(pythonSource);
        const pythonProblem = getProblem(pythonSource)!;
        expect(pythonProblem.languageSourceStem).toBeUndefined();
        expect(fs.existsSync(path.join(directory, `${javaStem}.py`))).toBe(false);
        choose('java');
        await switchProblemLanguage(pythonProblem);
        expect(view.problemPath).toBe(javaSource);
        choose('cpp');
        await switchProblemLanguage(getProblem(javaSource)!);
        expect(view.problemPath).toBe(source);
        expect(fs.readFileSync(getProbSaveLocation(source))).toEqual(metadata);
        expect(fs.readFileSync(source, 'utf8')).toBe('saved C++ source');
        expect(sourceDraft.text).toBe('unsaved C++ source');
    });

    test('an existing same-problem Java source receives only the original stem mapping and retains its own data', async () => {
        renameSource('4A');
        const javaSource = path.join(directory, 'Problem4A.java');
        fs.writeFileSync(javaSource, 'public class Problem4A { /* own code */ }');
        const draft = addDraft(javaSource, 'own unsaved Java source');
        saveProblem(javaSource, {
            ...problem, srcPath: javaSource, importRevision: 'old-java-revision',
            localTimeLimitMs: 1250, tests: [{ id: 91, input: 'Java input', output: 'Java output' }],
        });
        const originalJava = getProblem(javaSource)!;
        choose('java');
        await switchProblemLanguage(problem);
        expect(getProblem(javaSource)).toEqual({ ...originalJava, languageSourceStem: '4A' });
        expect(fs.readFileSync(javaSource, 'utf8')).toBe('public class Problem4A { /* own code */ }');
        expect(draft.text).toBe('own unsaved Java source');
        expect(draft.save).not.toHaveBeenCalled();
        choose('cpp');
        await switchProblemLanguage(getProblem(javaSource)!);
        expect(view.problemPath).toBe(source);
        expect(getProblem(source)?.tests).toEqual(problem.tests);
    });

    test.each([
        '../outside', '..\\outside', 'C:\\outside', '/outside', '\\\\host\\share',
        '', '.', '..', 'target/../../private', 'drive:name', '\0bad',
    ])('an injected language basename %s is rejected before saving or opening a picker', async (stem) => {
        const metadata = fs.readFileSync(getProbSaveLocation(source));
        problem.languageSourceStem = stem;
        choose('python');
        await expect(switchProblemLanguage(problem)).rejects.toThrow('语言源码文件名无效');
        expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
        expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
        expect(fs.readFileSync(getProbSaveLocation(source))).toEqual(metadata);
        expect(fs.readFileSync(source, 'utf8')).toBe('saved C++ source');
    });

    test('an existing target with an injected basename is preserved and cannot redirect a later switch', async () => {
        const target = path.join(directory, 'main.py');
        fs.writeFileSync(target, 'existing Python source');
        saveProblem(target, { ...problem, srcPath: target, languageSourceStem: '../outside' });
        const metadata = fs.readFileSync(getProbSaveLocation(target));
        choose('python');
        await expect(switchProblemLanguage(problem)).rejects.toThrow('语言源码文件名无效');
        expect(fs.readFileSync(getProbSaveLocation(target))).toEqual(metadata);
        expect(fs.readFileSync(target, 'utf8')).toBe('existing Python source');
        expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
    });
});
