import * as vscode from 'vscode';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import config from './config';
import { getJudgeViewProvider } from './extension';
import { getLocalRunState } from './localJudging';
import { getLanguageChoices } from './preferences';
import { getLanguageProfiles } from './languageSettingsStore';
import { getLanguage } from './utils';
import { readSourceTemplate } from './sourceTemplate';
import { composeFileName } from './fileName';
import {
    getProbSaveLocation,
    getProblem,
    getTestcaseDataDirectory,
    hasCurrentProblemRevision,
    ownedTestcaseFile,
    resolveTestcaseFieldPath,
    retainPendingTestcaseFile,
    saveProblem,
    testcaseDirectoryExists,
} from './parser';
import type { Problem, TestCase } from './types';

const labels: Record<string, string> = {
    cpp: 'C++', python: 'Python', rust: 'Rust', c: 'C', js: 'JavaScript',
    java: 'Java', ruby: 'Ruby', csharp: 'C#', go: 'Go', haskell: 'Haskell',
};
let switching = false;

class LanguageSwitchError extends Error {}
const javaReservedNames = new Set((
    'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null _ var yield record sealed permits'
).split(' '));
const javaSourceStem = (stem: string): string => {
    let name = path.basename(composeFileName(
        { contest: stem, title: '' }, 'contest', 'preserve', '', 'java',
    ), '.java').replace(/[^\p{L}\p{Nl}\p{Nd}_$]/gu, '_');
    if (!/^[\p{L}\p{Nl}_$]/u.test(name) || javaReservedNames.has(name)) name = `Problem${name}`;
    return name;
};
const sourceStem = (problem: Problem): string => {
    const stem = problem.languageSourceStem;
    if (stem === undefined) return path.basename(problem.srcPath, path.extname(problem.srcPath));
    if (typeof stem !== 'string' || !stem || stem === '.' || stem === '..' ||
        path.basename(stem) !== stem || /[<>:"/\\|?*\x00-\x1f]/.test(stem) || /[. ]$/.test(stem))
        throw new LanguageSwitchError('语言源码文件名无效。');
    return stem;
};
const samePath = (first: string, second: string): boolean =>
    path.relative(first, second) === '';
const openDocument = (file: string): vscode.TextDocument | undefined =>
    vscode.workspace.textDocuments.find((doc) =>
        doc.uri.scheme === 'file' && samePath(doc.uri.fsPath, file));

const assertCurrentProblem = (problem: Problem): void => {
    if (getLocalRunState().phase !== 'idle')
        throw new LanguageSwitchError('请先停止运行，再切换语言。');
    const currentPath = getJudgeViewProvider().problemPath;
    if (!currentPath || !samePath(currentPath, problem.srcPath) ||
        !hasCurrentProblemRevision(problem))
        throw new LanguageSwitchError('题目已变更，请重新选择语言。');
};

const assertSwitchDestination = (source: Problem, target: Problem): void => {
    if (getLocalRunState().phase !== 'idle')
        throw new LanguageSwitchError('请先停止运行，再切换语言。');
    const currentPath = getJudgeViewProvider().problemPath;
    if (!currentPath ||
        (!samePath(currentPath, source.srcPath) && !samePath(currentPath, target.srcPath)) ||
        !hasCurrentProblemRevision(source) || !hasCurrentProblemRevision(target))
        throw new LanguageSwitchError('题目已变更，请重新选择语言。');
};

const sameProblem = (first: Problem, second: Problem): boolean => {
    const firstUrl = first.cph?.canonicalUrl || first.url;
    const secondUrl = second.cph?.canonicalUrl || second.url;
    if (firstUrl || secondUrl) return firstUrl === secondUrl;
    // Remote identifiers alone are not unique across sites or Hydro domains.
    if (first.cph || second.cph) return false;
    return first.local === second.local && first.name === second.name &&
        first.group === second.group;
};

const existingFile = async (file: string): Promise<fs.Stats | undefined> => {
    try {
        const stat = await fs.promises.lstat(file);
        if (stat.isSymbolicLink() || !stat.isFile())
            throw new LanguageSwitchError('目标路径不是普通源码文件。');
        return stat;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
    }
};

/** Keep each language's existing source and problem data; only new associations copy samples. */
export const switchProblemLanguage = async (problem: Problem): Promise<void> => {
    if (switching) return;
    switching = true;
    const copiedFiles: string[] = [];
    const releaseCopies: (() => void)[] = [];
    let createdDataDirectory: string | undefined;
    let createdSource: { file: string; stat: fs.Stats } | undefined;
    let committed = false;
    try {
        assertCurrentProblem(problem);
        const originalStem = sourceStem(problem);
        // The view's debounce may not have persisted its latest sample edits.
        saveProblem(problem.srcPath, problem);
        const detected = getLanguage(problem.srcPath).name;
        const currentLanguage = detected === 'hs' ? 'haskell' : detected;
        const selected = await vscode.window.showQuickPick(
            getLanguageChoices().map((id) => ({
                label: labels[id] || id,
                description: id === currentLanguage ? '当前' : undefined,
                id,
            })),
            { placeHolder: '切换语言' },
        );
        if (!selected || selected.id === currentLanguage) return;
        assertCurrentProblem(problem);
        const extension = config.extensions[selected.id as keyof typeof config.extensions];
        if (!extension || !getLanguageChoices().includes(selected.id))
            throw new LanguageSwitchError('不支持所选语言。');
        const stem = selected.id === 'java'
            ? javaSourceStem(originalStem)
            : originalStem;
        const directory = path.dirname(problem.srcPath);
        let target = path.join(directory, `${stem}.${extension}`);
        if (selected.id === 'cpp') {
            for (const suffix of ['cpp', 'cc', 'cxx']) {
                const candidate = path.join(directory, `${stem}.${suffix}`);
                const associated = getProblem(candidate);
                if (associated && sameProblem(problem, associated) &&
                    ((await existingFile(candidate)) || openDocument(candidate))) {
                    target = candidate;
                    break;
                }
            }
        }
        const sourceStat = await existingFile(target);
        const existingDocument = openDocument(target);
        const associated = getProblem(target);
        if (associated?.languageSourceStem !== undefined && sourceStem(associated) !== originalStem)
            throw new LanguageSwitchError('目标文件对应其他源码文件名，无法切换。');
        if (associated && !sameProblem(problem, associated))
            throw new LanguageSwitchError('目标文件已关联其他题目，无法切换。');
        if (!associated && fs.existsSync(getProbSaveLocation(target)))
            throw new LanguageSwitchError('无法读取目标文件的题目信息。');
        assertCurrentProblem(problem);

        let contents = '';
        if (!sourceStat && !existingDocument) {
            const template = readSourceTemplate(getLanguageProfiles()[selected.id]?.template);
            if (template.diagnostic.status === 'unavailable' ||
                template.diagnostic.status === 'empty')
                throw new LanguageSwitchError('无法使用该语言模板，请在设置中重新选择。');
            contents = selected.id === 'java'
                ? template.contents.replace('CLASS_NAME', stem)
                : template.contents;
        }

        let targetProblem = associated;
        if (associated && stem !== originalStem && associated.languageSourceStem === undefined)
            targetProblem = { ...associated, languageSourceStem: originalStem };
        if (!targetProblem) {
            const dataDirectory = getTestcaseDataDirectory(target);
            const sourceFiles = new Map<TestCase, { input: string; output: string }>();
            for (const test of problem.tests) {
                if (test.storage !== 'file' && !test.inputFile && !test.outputFile) continue;
                const input = resolveTestcaseFieldPath(problem.srcPath, test, 'input');
                const output = resolveTestcaseFieldPath(problem.srcPath, test, 'output');
                if (!input || !output) throw new LanguageSwitchError('无法读取题目测试点文件。');
                for (const file of [input, output])
                    releaseCopies.push(retainPendingTestcaseFile(getTestcaseDataDirectory(problem.srcPath), file));
                sourceFiles.set(test, { input, output });
            }
            const tests: TestCase[] = [];
            for (const test of problem.tests) {
                if (test.storage !== 'file' && !test.inputFile && !test.outputFile) {
                    tests.push({ ...test });
                    continue;
                }
                if (!testcaseDirectoryExists(dataDirectory)) {
                    try {
                        await fs.promises.mkdir(dataDirectory);
                        createdDataDirectory = dataDirectory;
                    } catch (error) {
                        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                    }
                }
                testcaseDirectoryExists(dataDirectory);
                const copied: TestCase = { id: test.id, input: '', output: '', storage: 'file' };
                for (const field of ['input', 'output'] as const) {
                    const source = sourceFiles.get(test)![field];
                    const name = `${crypto.randomBytes(8).readBigUInt64BE()}.${field === 'input' ? 'in' : 'out'}`;
                    const destination = ownedTestcaseFile(dataDirectory, name);
                    await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
                    copiedFiles.push(destination);
                    releaseCopies.push(retainPendingTestcaseFile(dataDirectory, destination));
                    copied[field === 'input' ? 'inputFile' : 'outputFile'] = destination;
                    assertCurrentProblem(problem);
                }
                tests.push(copied);
            }
            targetProblem = {
                ...problem, srcPath: target, tests,
                importRevision: crypto.randomBytes(12).toString('hex'),
            };
            if (stem !== originalStem) targetProblem.languageSourceStem = originalStem;
            else delete targetProblem.languageSourceStem;
        }
        assertCurrentProblem(problem);
        if (associated ? !hasCurrentProblemRevision(associated) : fs.existsSync(getProbSaveLocation(target)))
            throw new LanguageSwitchError('目标题目已变更，请重新选择语言。');
        if (!sourceStat && !existingDocument) {
            await fs.promises.writeFile(target, contents, { encoding: 'utf8', flag: 'wx' });
            createdSource = { file: target, stat: await fs.promises.lstat(target) };
        }
        assertCurrentProblem(problem);
        if (associated ? !hasCurrentProblemRevision(associated) : fs.existsSync(getProbSaveLocation(target)))
            throw new LanguageSwitchError('目标题目已变更，请重新选择语言。');
        if (!associated || targetProblem !== associated) saveProblem(target, targetProblem);
        committed = true;
        const saved = getProblem(target);
        if (!saved) throw new LanguageSwitchError('无法读取切换后的题目信息。');
        const document = existingDocument || await vscode.workspace.openTextDocument(target);
        assertCurrentProblem(problem);
        const editor = await vscode.window.showTextDocument(document, vscode.ViewColumn.One);
        assertSwitchDestination(problem, saved);
        if (createdSource) {
            const marker = '$CURSOR_PLACEHOLDER';
            const offset = document.getText().indexOf(marker);
            if (offset !== -1) {
                const start = document.positionAt(offset);
                const end = document.positionAt(offset + marker.length);
                if (await editor.edit((edit) => edit.delete(new vscode.Range(start, end)))) {
                    editor.selection = new vscode.Selection(start, start);
                    editor.revealRange(new vscode.Range(start, start), vscode.TextEditorRevealType.InCenter);
                }
            }
        }
        assertSwitchDestination(problem, saved);
        await getJudgeViewProvider().extensionToJudgeViewMessage({ command: 'new-problem', problem: saved });
    } catch (error) {
        if (!committed) {
            await Promise.all(copiedFiles.map((file) => fs.promises.unlink(file).catch(() => undefined)));
            if (createdDataDirectory)
                await fs.promises.rmdir(createdDataDirectory).catch(() => undefined);
            if (createdSource && !openDocument(createdSource.file)) {
                const stat = await fs.promises.lstat(createdSource.file).catch(() => undefined);
                if (stat && stat.ino === createdSource.stat.ino &&
                    stat.mtimeMs === createdSource.stat.mtimeMs && stat.size === createdSource.stat.size)
                    await fs.promises.unlink(createdSource.file).catch(() => undefined);
            }
        }
        if (error instanceof LanguageSwitchError) throw error;
        globalThis.logger?.error?.('Problem language switch failed', error);
        throw new LanguageSwitchError('切换语言失败，请检查文件和模板。');
    } finally {
        releaseCopies.forEach((release) => release());
        switching = false;
    }
};
