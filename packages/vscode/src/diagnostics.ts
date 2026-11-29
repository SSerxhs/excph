import fs from 'fs';
import os from 'os';
import path from 'path';
import * as vscode from 'vscode';
import { getSubmissionManager } from './submission';
import { getLanguageProfiles } from './languageSettingsStore';
import { isDiagnosticTestMode, sanitizeDiagnosticText, sanitizeDiagnosticValue } from './diagnosticPrivacy';
import { getLastTemplateImport, readSourceTemplate } from './sourceTemplate';
export { sanitizeDiagnosticText } from './diagnosticPrivacy';

const MAX_LOG_FILE_BYTES = 2 * 1024 * 1024;

const readExtensionLogFiles = (directory: string, testMode: boolean): Record<string, string> => {
    if (!fs.existsSync(directory)) return {};
    const result: Record<string, string> = {};
    const visit = (current: string): void => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const fullPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                visit(fullPath);
            } else if (entry.isFile()) {
                const stat = fs.statSync(fullPath);
                const offset = Math.max(0, stat.size - MAX_LOG_FILE_BYTES);
                const handle = fs.openSync(fullPath, 'r');
                try {
                    const buffer = Buffer.alloc(stat.size - offset);
                    fs.readSync(handle, buffer, 0, buffer.length, offset);
                    const text = buffer.toString('utf8');
                    result[path.relative(directory, fullPath)] = testMode ? text : sanitizeDiagnosticText(text);
                } finally {
                    fs.closeSync(handle);
                }
            }
        }
    };
    visit(directory);
    return result;
};

export const extractLogs = async (
    context: vscode.ExtensionContext,
): Promise<void> => {
    const testMode = isDiagnosticTestMode();
    const packageJson = context.extension.packageJSON as {
        version?: string;
    };
    const manager = getSubmissionManager();
    const languages = getLanguageProfiles(context);
    const diagnostics = {
        generatedAt: new Date().toISOString(),
        exCPH: {
            version: packageJson.version,
            extensionMode: vscode.ExtensionMode[context.extensionMode],
            testMode,
        },
        vscode: {
            version: vscode.version,
            appName: vscode.env.appName,
            language: vscode.env.language,
            remoteName: vscode.env.remoteName,
            uiKind: vscode.UIKind[vscode.env.uiKind],
            workspaceTrusted: vscode.workspace.isTrusted,
            workspaceFolderCount:
                vscode.workspace.workspaceFolders?.length ?? 0,
        },
        runtime: {
            platform: process.platform,
            architecture: process.arch,
            osRelease: os.release(),
            node: process.versions.node,
            electron: process.versions.electron,
        },
        configuration: {
            general: vscode.workspace.getConfiguration('excph').get('general'),
            languages,
        },
        sourceTemplates: {
            files: Object.fromEntries(Object.entries(languages).map(
                ([language, profile]) => [
                    language,
                    readSourceTemplate(profile.template).diagnostic,
                ],
            )),
            lastImport: getLastTemplateImport(),
        },
        submission: manager
            ? await manager.diagnosticSnapshot()
            : { available: false },
    };
    const sections = [
        '=== exCPH diagnostics ===',
        JSON.stringify(testMode ? diagnostics : sanitizeDiagnosticValue(diagnostics), null, 2),
        '',
        '=== exCPH in-memory logs ===',
        testMode ? globalThis.storedLogs : sanitizeDiagnosticText(globalThis.storedLogs),
    ];
    const extensionLogs = readExtensionLogFiles(context.logUri.fsPath, testMode);
    for (const [name, content] of Object.entries(extensionLogs)) {
        sections.push('', `=== VS Code extension log: ${name} ===`, content);
    }

    const date = new Date().toISOString().replace(/[:.]/g, '-');
    const defaultDirectory = path.join(os.homedir(), 'Downloads');
    const defaultUri = vscode.Uri.file(
        path.join(
            fs.existsSync(defaultDirectory) ? defaultDirectory : os.homedir(),
            `exCPH-diagnostics-${date}.log`,
        ),
    );
    const destination = await vscode.window.showSaveDialog({
        defaultUri,
        filters: { '日志文件': ['log'], '文本文件': ['txt'] },
        saveLabel: '导出日志',
        title: '保存 exCPH 诊断日志',
    });
    if (!destination) return;
    await vscode.workspace.fs.writeFile(
        destination,
        Buffer.from(sections.join('\n'), 'utf8'),
    );
    const action = await vscode.window.showInformationMessage(
        'exCPH 诊断日志已提取。',
        '打开日志',
    );
    if (action === '打开日志') {
        await vscode.window.showTextDocument(destination);
    }
};
