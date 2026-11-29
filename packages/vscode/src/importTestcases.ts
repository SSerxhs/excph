import * as vscode from 'vscode';
import crypto from 'crypto';
import { getProblem, getTestcaseDataDirectory, saveProblem } from './parser';
import { cacheTestcaseDataFromPaths } from './testcaseImport';
import { getJudgeViewProvider } from './extension';
import { getLocalRunState } from './localJudging';
import { Problem } from './types';

let importing = false;

export const importTestcases = async (
    currentProblem?: Problem,
): Promise<void> => {
    if (importing || getLocalRunState().phase !== 'idle') {
        void vscode.window.showInformationMessage(
            '请等待当前操作结束，再导入测试点。',
        );
        return;
    }
    const sourcePath =
        currentProblem?.srcPath ??
        vscode.window.activeTextEditor?.document.fileName;
    if (!sourcePath) {
        void vscode.window.showErrorMessage(
            '请先打开已关联题目的源码，再导入测试点。',
        );
        return;
    }
    const problem = currentProblem ?? getProblem(sourcePath);
    if (!problem) {
        void vscode.window.showErrorMessage('请先为当前源码创建或添加题目。');
        return;
    }
    importing = true;
    let imported: Awaited<ReturnType<typeof cacheTestcaseDataFromPaths>> | undefined;
    let committed = false;
    try {
        if (currentProblem) saveProblem(sourcePath, currentProblem);
        const importSource = await vscode.window.showQuickPick(
            [
                { label: '两个数据文件', sourceType: 'files' as const },
                { label: '目录', sourceType: 'directory' as const },
                { label: 'ZIP 压缩包', sourceType: 'zip' as const },
            ],
            { title: '导入测试点', placeHolder: '选择数据来源' },
        );
        if (!importSource) return;
        const selected = await vscode.window.showOpenDialog({
            canSelectFiles: importSource.sourceType !== 'directory',
            canSelectFolders: importSource.sourceType === 'directory',
            canSelectMany: importSource.sourceType === 'files',
            filters:
                importSource.sourceType === 'zip'
                    ? { ZIP: ['zip'] }
                    : undefined,
            title:
                importSource.sourceType === 'files'
                    ? '选择两个数据文件'
                    : importSource.sourceType === 'directory'
                      ? '选择测试点目录'
                      : '选择 ZIP 压缩包',
            openLabel: '导入测试点',
        });
        if (!selected?.length) return;
        if (getLocalRunState().phase !== 'idle') {
            void vscode.window.showInformationMessage(
                '请先停止运行，再导入测试点。',
            );
            return;
        }
        imported = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'exCPH：正在导入测试点...',
                cancellable: false,
            },
            () =>
                cacheTestcaseDataFromPaths(
                    selected.map((item) => item.fsPath),
                    getTestcaseDataDirectory(sourcePath),
                ),
        );
        // Focus before committing so asynchronous view setup cannot undo it.
        await getJudgeViewProvider().focus();
        if (getLocalRunState().phase !== 'idle') {
            void vscode.window.showInformationMessage(
                '请先停止运行，再导入测试点。',
            );
            return;
        }
        const latestProblem = getProblem(sourcePath);
        if (!latestProblem) {
            throw new Error('题目已删除或数据无法读取，请重新打开题目。');
        }
        let nextId = Math.max(
            Date.now(),
            ...latestProblem.tests.map((test) => test.id + 1),
        );
        const addedTests = imported.tests.map((test) => {
            const id = nextId++;
            return {
                id,
                input: '',
                output: '',
                storage: 'file' as const,
                inputFile: test.inputFile,
                outputFile: test.outputFile,
            };
        });
        const updatedProblem: Problem = {
            ...latestProblem,
            importRevision: crypto.randomBytes(16).toString('hex'),
            tests: [...latestProblem.tests, ...addedTests],
        };
        saveProblem(sourcePath, updatedProblem);
        committed = true;
        imported.release();
        const savedProblem = getProblem(sourcePath);
        if (!savedProblem) throw new Error('已保存的测试点数据无法读取。');
        getJudgeViewProvider().extensionToJudgeViewMessage({
            command: 'new-problem',
            problem: savedProblem,
        });
        void vscode.window.showInformationMessage(
            `exCPH：已导入 ${imported.tests.length} 个测试点。`,
        );
    } catch (error) {
        globalThis.logger.error('Testcase import failed', error);
        void vscode.window.showErrorMessage(
            `exCPH 导入测试点失败：${
                error instanceof Error ? error.message : String(error)
            }`,
        );
    } finally {
        if (imported && !committed) {
            await imported.cleanup().catch((error) =>
                globalThis.logger?.warn?.(
                    '无法清理导入的测试点文件',
                    error,
                ),
            );
        }
        importing = false;
    }
};
