import crypto from 'crypto';
import * as vscode from 'vscode';
import { detectAutomaticRcmp, outputFormatText } from '@cph/protocol';
import { builtinCheckerPath } from './builtinCheckers';
import type { Problem } from './types';

/** This import enhancement must never prevent importing or running a task. */
export const applyAutomaticChecker = (problem: Problem, previous?: Problem | null): void => {
    try {
        delete problem.automaticChecker;
        problem.outputFormat = outputFormatText(problem.outputFormat);
        const sameProblem = previous &&
            (previous.cph?.canonicalUrl ?? previous.url) === (problem.cph?.canonicalUrl ?? problem.url);
        const previousWasManual = previous && (previous.checkerManuallySelected ||
            (previous.customCheckerPath?.trim() && (!previous.automaticChecker ||
                previous.customCheckerPath !== builtinCheckerPath(previous.automaticChecker.id))));
        if (sameProblem && previousWasManual) {
            problem.customCheckerPath = previous.customCheckerPath;
            problem.checkerManuallySelected = true;
            return;
        }
        if (problem.checkerManuallySelected || problem.customCheckerPath?.trim()) return;
        const id = detectAutomaticRcmp(problem.outputFormat, problem.tests, problem.interactive);
        if (!id) return;
        const noticeKey = crypto.createHash('sha256').update(JSON.stringify([
            problem.url, id, problem.outputFormat, problem.tests.map((test) => test.output),
        ])).digest('hex');
        problem.customCheckerPath = builtinCheckerPath(id);
        problem.automaticChecker = { id, noticeKey };
    } catch {
        // Retain the default checker if any optional metadata cannot be read.
    }
};

const shownThisSession = new Set<string>();

/** Host-owned notice state cannot be reset by a delayed webview save. */
export const showAutomaticCheckerNotice = (problem: Problem): void => {
    try {
        const hint = problem.automaticChecker;
        if (!hint || !['rcmp4', 'rcmp6', 'rcmp9'].includes(hint.id) ||
            !/^[a-f0-9]{64}$/.test(hint.noticeKey) || problem.checkerManuallySelected ||
            problem.customCheckerPath !== builtinCheckerPath(hint.id)) return;
        const key = `cph.automaticChecker.${crypto.createHash('sha256').update(problem.srcPath).digest('hex')}`;
        const sessionKey = `${key}:${hint.noticeKey}`;
        if (shownThisSession.has(sessionKey) || globalThis.context.workspaceState.get(key) === hint.noticeKey) return;
        shownThisSession.add(sessionKey);
        // Neither storage nor dismissing the toast is part of the run pipeline.
        void Promise.resolve(globalThis.context.workspaceState.update(key, hint.noticeKey)).catch(() => {});
        void Promise.resolve(vscode.window.showInformationMessage(`已自动识别为 ${hint.id}`)).catch(() => {});
    } catch {
        // Notification storage is optional too; never fail a local run.
    }
};
