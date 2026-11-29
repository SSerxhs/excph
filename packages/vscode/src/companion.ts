import http from 'http';
import config from './config';
import { Problem } from './types';
import { getProblem, saveProblem } from './parser';
import { applyAutomaticChecker } from './automaticChecker';
import * as vscode from 'vscode';
import path from 'path';
import { writeFileSync, existsSync } from 'fs';
import { randomId } from './utils';
import {
    getDefaultLanguagesPref,
    getFileNameComposition,
    getLanguageChoices,
    getLanguageTemplateFileLocation,
    getProblemIndexCase,
    wordRegex,
    doTemplateFileVariableReplacement,
} from './preferences';
import { getJudgeViewProvider } from './extension';
import { resolveLanguageCreationOptions } from './utilsPure';
import { composeFileName, fileNameComponents, fileNameSite } from './fileName';
import localize from './i18n';
import { SubmissionManager } from './submission/SubmissionManager';
import { enrichProblemMetadata } from './utils/problemMetadata';
import { WindowClient } from './windows/WindowClient';
import { isLocalCompanionRequest } from './windows/WindowBroker';
import { UserServiceState } from './windows/UserServiceState';
import { readSourceTemplate, recordTemplateImport } from './sourceTemplate';

export const setupCompanionServer = (context: vscode.ExtensionContext) => {
    try {
        const userService = new UserServiceState();
        let handleSubmissionHttp: SubmissionManager['handleHttp'] = async () =>
            false;
        const server = http.createServer((req, res) => {
            const respond = (status: number, body: unknown) => {
                res.writeHead(status, {
                    'content-type': 'application/json',
                    'access-control-allow-origin': '*',
                });
                res.end(JSON.stringify(body));
            };
            const handle = async () => {
                if (!isLocalCompanionRequest(req)) {
                    respond(403, { error: 'local_clients_only' });
                    return;
                }
                if (await handleSubmissionHttp(req, res)) return;
                if (req.method !== 'POST' || req.url !== '/') {
                    respond(404, { error: 'not_found' });
                    return;
                }
                if (!vscode.workspace.workspaceFolders?.length) {
                    respond(409, { error: 'open_a_folder_in_target_window' });
                    return;
                }
                const chunks: Buffer[] = [];
                let size = 0;
                for await (const chunk of req) {
                    size += chunk.length;
                    if (size > 16 * 1024 * 1024) {
                        respond(413, { error: 'problem_too_large' });
                        return;
                    }
                    chunks.push(Buffer.from(chunk));
                }
                let problem: Problem;
                try {
                    problem = JSON.parse(
                        Buffer.concat(chunks).toString('utf8'),
                    );
                    if (
                        !problem ||
                        typeof problem.name !== 'string' ||
                        typeof problem.url !== 'string' ||
                        !Array.isArray(problem.tests) ||
                        problem.tests.some(
                            (test) =>
                                !test ||
                                typeof test.input !== 'string' ||
                                typeof test.output !== 'string',
                        ) ||
                        !/^https?:$/.test(new URL(problem.url).protocol)
                    )
                        throw new Error('Invalid problem');
                } catch {
                    respond(400, { error: 'invalid_companion_problem' });
                    return;
                }
                await handleNewProblem(problem);
                respond(200, { ok: true });
            };
            void handle().catch((error: Error) => {
                globalThis.logger.error('Companion import failed', error);
                void vscode.window.showErrorMessage(
                    `exCPH 导入失败：${error.message}`,
                );
                if (!res.headersSent) respond(500, { error: 'import_failed' });
                else res.destroy();
            });
        });
        const submissionManager = new SubmissionManager(
            context,
            server,
            userService,
        );
        handleSubmissionHttp = submissionManager.handleHttp;
        server.once('listening', () => {
            const address = server.address();
            if (!address || typeof address === 'string') return;
            const client = new WindowClient(context, address.port, userService);
            context.subscriptions.push(client);
            void client.start().catch((error: Error) => {
                globalThis.logger.error(
                    'Could not initialize multi-window service',
                    error,
                );
                void vscode.window.showErrorMessage(
                    `exCPH 本机服务启动失败：${error.message}`,
                );
            });
        });
        server.listen(0, '127.0.0.1');
        server.on('error', (err) => {
            submissionManager.dispose();
            vscode.window.showErrorMessage(
                localize(
                    'cph.companion.serverError',
                    '当前窗口的 exCPH 本地服务无法启动：{0}',
                    err.message,
                ),
            );
        });
        context.subscriptions.push(submissionManager);
        return { server, submissionManager };
    } catch (e) {
        globalThis.logger.error('Companion server error :', e);
        void vscode.window.showErrorMessage(
            `无法启动 exCPH 本机服务： ${
                e instanceof Error ? e.message : String(e)
            }`,
        );
    }
};

export const getProblemFileName = (problem: Problem, ext: string) => {
    const site = fileNameSite(problem);
    return composeFileName(
        fileNameComponents(problem),
        getFileNameComposition(site),
        getProblemIndexCase(site),
        wordRegex(),
        ext,
    );
};

/** Handle the `problem` sent by Competitive Companion, such as showing the webview, opening an editor, managing layout etc. */
export const handleNewProblem = async (problem: Problem) => {
    const folder = vscode.workspace.workspaceFolders?.[0].uri.fsPath;
    if (folder === undefined) {
        vscode.window.showInformationMessage(
            localize('cph.companion.openFolder', '请先打开一个文件夹。'),
        );
        return;
    }
    const configuredLanguages = getDefaultLanguagesPref();
    const languageOptions = resolveLanguageCreationOptions(
        configuredLanguages.map((item) => item.language),
        getLanguageChoices(),
        new Set(Object.keys(config.extensions)),
    );
    let selectedLanguage: string;
    if (languageOptions.automatic) {
        selectedLanguage = languageOptions.automatic;
    } else {
        const selected = await vscode.window.showQuickPick(
            languageOptions.choices,
        );
        if (!selected) {
            vscode.window.showInformationMessage(
                localize(
                    'cph.companion.aborted',
                    '已中止创建新文件',
                ),
            );
            return;
        }
        selectedLanguage = selected;
    }
    const extn =
        config.extensions[selectedLanguage as keyof typeof config.extensions];
    let url: URL;
    try {
        url = new URL(problem.url);
    } catch (err) {
        globalThis.logger.error(err);
        return null;
    }
    enrichProblemMetadata(problem);
    if (url.hostname == 'open.kattis.com') {
        const splitUrl = problem.url.split('/');
        problem.name = splitUrl[splitUrl.length - 1];
    }
    const problemFileName = getProblemFileName(problem, extn);
    const srcPath = path.join(folder, problemFileName);
    const openSource = vscode.workspace.textDocuments?.find(
        (document) => path.relative(document.uri.fsPath, srcPath) === '',
    );
    const sourceExists = existsSync(srcPath) || openSource !== undefined;
    if (sourceExists) {
        const choice = await vscode.window.showWarningMessage(
            `文件“${problemFileName}”已存在，是否覆盖？`,
            { modal: true, detail: '覆盖将替换源码和题目测试点。' },
            { title: '覆盖' },
            { title: '取消', isCloseAffordance: true },
        );
        if (choice?.title !== '覆盖') return;
    }

    // Add fields absent in competitive companion.
    problem.srcPath = srcPath;
    problem.tests = problem.tests.map((testcase, index) => ({
        ...testcase,
        // Pass in index to avoid generating duplicate id
        id: randomId(index),
    }));

    // Templates follow the language selected automatically or from the menu.
    const templateLocation = getLanguageTemplateFileLocation(
        selectedLanguage,
        configuredLanguages,
    );
    const template = readSourceTemplate(templateLocation);
    const templateImport = {
        timestamp: new Date().toISOString(),
        language: selectedLanguage,
        srcPath,
        sourceExisted: sourceExists,
        template: template.diagnostic,
    };
    recordTemplateImport({ ...templateImport, result: 'pending' });
    if (template.diagnostic.status === 'unavailable' ||
        template.diagnostic.status === 'empty') {
        recordTemplateImport({ ...templateImport, result: 'failed' });
        const message = template.diagnostic.status === 'empty'
            ? `模板文件为空：${templateLocation}`
            : `无法读取模板文件：${templateLocation}（${template.diagnostic.errorCode}）`;
        globalThis.logger.error('Source template import failed', templateImport);
        throw new Error(`${message}。请在评测视图右上角齿轮中重新选择模板。`);
    }
    let templateContents = template.contents;
    if (template.diagnostic.status === 'ready') {
        if (extn == 'java') {
            const className = path.basename(problemFileName, '.java');
            templateContents = templateContents.replace('CLASS_NAME', className);
        }
        if (doTemplateFileVariableReplacement()) {
            const now = new Date();
            const pad2 = (value: number) => value.toString().padStart(2, '0');
            const date = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
            const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
            const templateVariables: Record<string, unknown> = {
                ...problem,
                date,
                time,
            };

            for (const [key, value] of Object.entries(templateVariables)) {
                let replaceWith = JSON.stringify(value);
                replaceWith = replaceWith.substring(1, replaceWith.length - 1);
                templateContents = templateContents.replace(`$${key}$`, replaceWith);
            }
        }
    }

    let doc: vscode.TextDocument;
    if (sourceExists) {
        doc = openSource ?? await vscode.workspace.openTextDocument(srcPath);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
            doc.uri,
            new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
            templateContents,
        );
        if (!(await vscode.workspace.applyEdit(edit)) || !(await doc.save())) {
            recordTemplateImport({ ...templateImport, result: 'failed' });
            vscode.window.showErrorMessage(`无法覆盖文件：${srcPath}`);
            return;
        }
    } else {
        // Do not overwrite a file created by another import while choosing a language.
        writeFileSync(srcPath, templateContents, { flag: 'wx' });
        doc = await vscode.workspace.openTextDocument(srcPath);
    }

    applyAutomaticChecker(problem, getProblem(srcPath));
    saveProblem(srcPath, problem);
    const savedProblem = getProblem(srcPath);
    if (!savedProblem) {
        recordTemplateImport({ ...templateImport, result: 'failed' });
        throw new Error('无法读取已保存的题目测试点。');
    }

    // If webview may be focused, close it, to prevent layout bug.
    if (vscode.window.activeTextEditor == undefined) {
        getJudgeViewProvider().extensionToJudgeViewMessage({
            command: 'new-problem',
            problem: undefined,
        });
    }

    const editor = await vscode.window.showTextDocument(
        doc,
        vscode.ViewColumn.One,
    );

    // Move cursor to the first occurrence of $CURSOR_PLACEHOLDER and remove it
    const cursorPlaceholder = '$CURSOR_PLACEHOLDER';
    const text = doc.getText();
    const index = text.indexOf(cursorPlaceholder);
    if (index !== -1) {
        const start = doc.positionAt(index);
        const end = doc.positionAt(index + cursorPlaceholder.length);
        await editor.edit((editBuilder) => {
            editBuilder.delete(new vscode.Range(start, end));
        });
        // Set selection and reveal AFTER the edit so it isn't reset
        editor.selection = new vscode.Selection(start, start);
        editor.revealRange(
            new vscode.Range(start, start),
            vscode.TextEditorRevealType.InCenter,
        );
    }
    recordTemplateImport({
        ...templateImport,
        result: 'imported',
        editorCharacters: doc.getText().length,
    });

    getJudgeViewProvider().extensionToJudgeViewMessage({
        command: 'new-problem',
        problem: savedProblem,
    });
};
