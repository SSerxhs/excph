import crypto from 'crypto';
import fs from 'fs';
import * as vscode from 'vscode';
import {
    PROTOCOL_VERSION,
    SubmissionRequest,
    identifyProblem,
    isWithinSubmissionDebounce,
    languageFromFileName,
    parseContestReference,
} from '@cph/protocol';
import { getProblem } from '../parser';
import { SubmissionManager } from './SubmissionManager';
import { handleNewProblem } from '../companion';
import type { Problem } from '../types';
import { getSubmissionLanguagePreferences } from '../preferences';

let manager: SubmissionManager | undefined;
let lastSubmitCommandAt = 0;
const SUBMIT_OJS = [
    'codeforces',
    'nowcoder',
    'luogu',
    'atcoder',
    'qoj',
    'pta',
    'libreoj',
    'virtualjudge',
    'yosupo',
    'hdu',
    'codechef',
    'kattis',
    'spoj',
    'hydro',
    'jisuanke',
] as const;

export const setSubmissionManager = (value: SubmissionManager): void => {
    manager = value;
};

export const getSubmissionManager = (): SubmissionManager | undefined =>
    manager;

export const submitSolution = async (sourcePath?: string): Promise<boolean> => {
    const commandAt = Date.now();
    if (isWithinSubmissionDebounce(lastSubmitCommandAt, commandAt)) {
        void vscode.window.showWarningMessage('已阻止 500ms 内的重复提交。');
        return false;
    }
    lastSubmitCommandAt = commandAt;
    let document = vscode.window.activeTextEditor?.document;
    if (sourcePath) {
        try {
            document = await vscode.workspace.openTextDocument(sourcePath);
        } catch {
            document = undefined;
        }
    }
    if (!document || !manager) {
        vscode.window.showErrorMessage(
            '请先打开支持提交的源码文件。',
        );
        return false;
    }
    if (!manager.ownsCompanionPort()) {
        vscode.window.showErrorMessage(
            '当前 VS Code 窗口的 exCPH 本机服务未启动。',
        );
        return false;
    }
    if (!manager.hasConnectedBrowser()) {
        void vscode.window.showErrorMessage(
            '浏览器后端未连接，已取消本次提交。请启动或更新浏览器后端，连接后重新提交。',
        );
        return false;
    }
    await document.save();
    const problem = getProblem(document.fileName);
    if (!problem) {
        vscode.window.showErrorMessage(
            '当前文件尚未关联题目。',
        );
        return false;
    }
    const parsedIdentity = identifyProblem(problem.url);
    const identity =
        problem.cph && SUBMIT_OJS.some((oj) => oj === problem.cph?.oj)
            ? {
                  oj: problem.cph.oj as (typeof SUBMIT_OJS)[number],
                  problem: {
                      url: problem.cph.canonicalUrl,
                      id: problem.cph.problemId,
                      contestId: problem.cph.contestId,
                      index: problem.cph.index,
                  },
              }
            : parsedIdentity;
    if (!identity) {
        vscode.window.showErrorMessage('当前网址尚不支持直接提交。');
        return false;
    }
    if (identity.oj === 'luogu') {
        vscode.window.showWarningMessage(
            '洛谷直接提交功能当前已禁用；题目抓取和本地评测仍可使用。',
        );
        return false;
    }
    if (!manager.hasConnectedBrowser()) {
        vscode.window.showErrorMessage(
            '浏览器后端当前未连接，已取消提交。重新连接后请手动再次提交。',
        );
        return false;
    }
    const language = languageFromFileName(document.fileName);
    if (!language) {
        vscode.window.showErrorMessage(
            '当前源码语言暂不支持提交。',
        );
        return false;
    }
    const sourceCode = fs.readFileSync(document.fileName, 'utf8');
    if (!sourceCode.trim()) {
        vscode.window.showErrorMessage('当前源码文件为空。');
        return false;
    }
    const request: SubmissionRequest = {
        protocolVersion: PROTOCOL_VERSION,
        jobId: crypto.randomUUID(),
        oj: identity.oj,
        problem: identity.problem,
        language,
        languagePreferences: getSubmissionLanguagePreferences(),
        sourceCode,
        sourceHash: crypto
            .createHash('sha256')
            .update(sourceCode.replace(/\r\n?/g, '\n'))
            .digest('hex'),
        createdAt: new Date().toISOString(),
    };
    if (!manager.enqueue(request, commandAt)) {
        void vscode.window.showWarningMessage('已阻止 500ms 内的重复提交。');
        return false;
    }
    return true;
};

export const cancelSubmission = (): void => {
    if (!manager?.cancel()) {
        void vscode.window.showInformationMessage(
            '没有可取消的待提交任务，已提交的评测记录无法撤回。',
        );
    }
};

export const openSubmission = async (): Promise<void> => {
    const latest = manager?.latestSubmission();
    const url = latest?.detailUrl ?? latest?.problem.url;
    if (!url) {
        void vscode.window.showInformationMessage(
            '暂无可打开的提交记录。',
        );
        return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(url));
};

export const parseTask = async (): Promise<void> => {
    if (!manager) return;
    if (!manager.ownsCompanionPort()) {
        vscode.window.showErrorMessage(
            '当前 VS Code 窗口的 exCPH 本机服务未启动。',
        );
        return;
    }
    try {
        const task = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'exCPH：正在解析浏览器中的当前题目...',
                cancellable: false,
            },
            () => manager!.requestParse(),
        );
        await handleNewProblem(task as unknown as Problem);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`exCPH 解析失败：${message}`);
    }
};

const contestLabel = {
    codeforces: 'Codeforces',
    atcoder: 'AtCoder',
    nowcoder: '牛客',
    qoj: 'QOJ',
} as const;

export const addContest = async (): Promise<void> => {
    if (!manager) return;
    if (!vscode.workspace.workspaceFolders?.[0]) {
        void vscode.window.showErrorMessage('请先打开一个工作区目录。');
        return;
    }
    const input = await vscode.window.showInputBox({
        title: 'exCPH：添加比赛',
        prompt: '输入 Codeforces 比赛编号，或受支持 OJ 的比赛地址',
        placeHolder: 'Codeforces / AtCoder / 牛客竞赛 / QOJ（含 UOJ）比赛地址',
        ignoreFocusOut: true,
    });
    if (input === undefined) return;
    const contest = parseContestReference(input);
    if (!contest) {
        void vscode.window.showErrorMessage(
            '请输入 Codeforces 比赛编号，或有效的 Codeforces、AtCoder、牛客、QOJ 比赛地址。',
        );
        return;
    }
    const label = contestLabel[contest.oj];
    try {
        const tasks = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `exCPH：正在添加 ${label} 比赛 ${contest.contestId}...`,
                cancellable: false,
            },
            () => manager!.requestContest(contest),
        );
        for (const task of tasks) {
            await handleNewProblem(task as unknown as Problem);
        }
        void vscode.window.showInformationMessage(
            `exCPH：已添加 ${label} 比赛 ${contest.contestId}，共 ${tasks.length} 题。`,
        );
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!manager.hasConnectedBrowser()) {
            void vscode.window.showErrorMessage(message);
        } else {
            void vscode.window.showErrorMessage(
                `exCPH 添加 ${label} 比赛失败：${message}`,
            );
        }
    }
};

/** Kept for existing keybindings and callers from 0.0.77. */
export const addCodeforcesContest = addContest;
