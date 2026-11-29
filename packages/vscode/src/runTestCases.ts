import * as vscode from 'vscode';
import { checkUnsupported, randomId } from './utils';
import { Problem, RunProfile } from './types';
import { getProblem, saveProblem } from './parser';
import runAllAndSave from './webview/processRunAll';
import path from 'path';
import { getJudgeViewProvider } from './extension';
import localize from './i18n';
import { readRunProfiles } from './runProfiles';

/**
 * Execution for the run testcases command. Runs all testcases for the active
 * editor. If the active editor does not have any saved testaces, presents an
 * option to the user to either download them from a codeforces URL or manually
 * create an empty testcases file and show it in the results section.
 */
export default async (runIndex = 1) => {
    const editor = vscode.window.activeTextEditor;
    if (editor === undefined) {
        checkUnsupported('');
        return;
    }
    const srcPath = editor.document.fileName;
    if (checkUnsupported(srcPath)) {
        return;
    }
    const runProfile: RunProfile | undefined = readRunProfiles(srcPath)[runIndex - 1]?.id;
    if (runProfile === undefined) return;

    const problem = getProblem(srcPath);

    if (!problem) {
        createLocalProblem(editor);
        return;
    }
    getJudgeViewProvider().focus();
    getJudgeViewProvider().extensionToJudgeViewMessage({
        command: 'new-problem',
        problem: problem,
    });
    await runAllAndSave(problem, undefined, runProfile);
};

const createLocalProblem = async (editor: vscode.TextEditor) => {
    const srcPath = editor.document.fileName;
    if (checkUnsupported(srcPath)) {
        return;
    }

    const newProblem: Problem = {
        name: localize(
            'cph.runTestCases.localPrefix',
            '本地：{0}',
            path.basename(srcPath).split('.')[0],
        ),
        url: srcPath,
        tests: [
            {
                id: randomId(null),
                input: '',
                output: '',
            },
        ],
        interactive: false,
        memoryLimit: 1024,
        timeLimit: 3000,
        srcPath,
        group: 'local',
        local: true,
    };
    saveProblem(srcPath, newProblem);
    getJudgeViewProvider().focus();
    getJudgeViewProvider().extensionToJudgeViewMessage({
        command: 'new-problem',
        problem: newProblem,
    });
};
