import { extractLogs, sanitizeDiagnosticText } from '../diagnostics';
import { sanitizeDiagnosticValue } from '../diagnosticPrivacy';
import { initializeDiagnosticLogger } from '../diagnosticLogger';
import * as vscode from 'vscode';
import fs from 'fs';
import os from 'os';
import path from 'path';

let mockTestMode = false;
let mockTemplateLocation = '';
jest.mock('../releaseStage', () => ({ get IS_TEST_STAGE() { return mockTestMode; } }));
jest.mock('vscode', () => ({
    workspace: {
        workspaceFolders: [],
        getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
        fs: { writeFile: jest.fn() },
    },
    window: { showSaveDialog: jest.fn(), showInformationMessage: jest.fn() },
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    env: { appName: 'Code', language: 'zh-cn', uiKind: 1 },
    ExtensionMode: { 1: 'Production' },
    UIKind: { 1: 'Desktop' },
}), {
    virtual: true,
});
jest.mock('../languageSettingsStore', () => ({
    getLanguageProfiles: () => ({
        cpp: { template: mockTemplateLocation, args: ['FIXTURE_COMPILER_ARGUMENT'] },
    }),
}));
afterEach(() => { mockTestMode = false; mockTemplateLocation = ''; });

test('legacy log exports redact streams, escaped text and composite sensitive values', () => {
    const payload = {
        stdout: 'private stdout "with quotes"\nnext line',
        stderr: 'private stderr',
        stdin: 'private stdin',
        args: ['private argument', { nested: 'private nested argument' }],
        token: { value: 'private token' },
        password: 123456,
        checkerId: 'wcmp',
    };
    const prefix = '2026-01-01 warning: ';
    const text = sanitizeDiagnosticText(prefix + JSON.stringify(payload));
    const result = JSON.parse(text.slice(prefix.length));
    for (const key of ['stdout', 'stderr', 'stdin', 'args', 'token', 'password'])
        expect(result[key]).toBe('<redacted>');
    expect(result.checkerId).toBe('wcmp');
    expect(text).not.toContain('private ');
});

test('the test build keeps raw arguments and stacks while a release build redacts them', () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
        mockTestMode = true;
        initializeDiagnosticLogger();
        const payload: Record<string, unknown> = { stdout: 'FIXTURE_RAW_OUTPUT', srcPath: path.join(os.homedir(), 'private-location', 'main.cpp') };
        payload.circular = payload;
        const failure = new Error('FIXTURE_ERROR_DETAIL');
        globalThis.logger.warn('Test failure', payload);
        globalThis.logger.error(failure);
        expect(warning).toHaveBeenCalledWith('Test failure', payload);
        expect(error).toHaveBeenCalledWith(failure);
        expect(globalThis.storedLogs).toContain('FIXTURE_RAW_OUTPUT');
        expect(globalThis.storedLogs).toContain('private-location');
        expect(globalThis.storedLogs).toContain(failure.stack);
        expect(globalThis.storedLogs).not.toContain('<redacted>');
        mockTestMode = false;
        initializeDiagnosticLogger();
        warning.mockClear();
        globalThis.logger.warn('Test failure', payload);
        expect(globalThis.storedLogs).not.toMatch(/FIXTURE_RAW_OUTPUT|private-location/);
        expect(warning.mock.calls[0]).toHaveLength(1);
    } finally {
        warning.mockRestore();
        error.mockRestore();
    }
});

test.each([false, true])('export honors the build stage %s for configuration, memory and on-disk logs', async (testMode) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'excph-log-mode-'));
    try {
        mockTestMode = testMode;
        mockTemplateLocation = path.join(directory, 'template.cpp');
        const template = '// FIXTURE_TEMPLATE_SOURCE\nint main() {}\n';
        fs.writeFileSync(mockTemplateLocation, template);
        const logDirectory = path.join(directory, 'logs');
        fs.mkdirSync(logDirectory);
        jest.mocked(vscode.workspace.fs.writeFile).mockClear();
        jest.mocked(vscode.window.showSaveDialog).mockResolvedValue({ fsPath: path.join(directory, 'export.log') } as vscode.Uri);
        const payload = JSON.stringify({ stdout: 'FIXTURE_DISK_OUTPUT', token: 'FIXTURE_DISK_TOKEN', srcPath: path.join(os.homedir(), 'private-location', 'main.cpp') });
        fs.writeFileSync(path.join(logDirectory, 'extension.log'), payload);
        globalThis.storedLogs = JSON.stringify({ stderr: 'FIXTURE_MEMORY_DETAIL' });
        await extractLogs({ extension: { packageJSON: { version: 'fixture' } }, extensionMode: 1, logUri: { fsPath: logDirectory } } as unknown as vscode.ExtensionContext);
        const exported = Buffer.from(jest.mocked(vscode.workspace.fs.writeFile).mock.calls[0][1]).toString('utf8');
        expect(exported).toContain(`"testMode": ${testMode}`);
        expect(exported).toContain('"sourceTemplates"');
        expect(exported).toContain('"status": "ready"');
        expect(exported).toContain(`"bytes": ${Buffer.byteLength(template)}`);
        expect(exported).not.toContain('FIXTURE_TEMPLATE_SOURCE');
        for (const value of ['FIXTURE_DISK_OUTPUT', 'FIXTURE_DISK_TOKEN', 'FIXTURE_MEMORY_DETAIL', 'FIXTURE_COMPILER_ARGUMENT', 'private-location']) {
            if (testMode) expect(exported).toContain(value);
            else expect(exported).not.toContain(value);
        }
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('diagnostic objects redact sensitive keys at every depth', () => {
    expect(sanitizeDiagnosticValue({ tests: [{ input: [1, 2], output: null }], env: { key: 'private' } }))
        .toEqual({ tests: [{ input: '<redacted>', output: '<redacted>' }], env: '<redacted>' });
});

test('only sanitized warning/error text reaches the console or diagnostic buffer', () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
        initializeDiagnosticLogger();
        const payload: Record<string, unknown> = {
            stdout: 'private output', input: 'private input', token: 'private token',
            srcPath: path.join(os.homedir(), 'private-location', 'main.cpp'),
        };
        payload.circular = payload;
        globalThis.logger.log('verbose message', payload);
        globalThis.logger.debug('verbose debug', payload);
        expect(globalThis.storedLogs).toBe('');
        globalThis.logger.warn('Failed to execute', payload);
        globalThis.logger.error(new Error('Open failed: ' + path.join(os.homedir(), 'private-location')));
        const recorded = globalThis.storedLogs + JSON.stringify(warning.mock.calls) + JSON.stringify(error.mock.calls);
        expect(recorded).toContain('Failed to execute');
        expect(recorded).not.toMatch(/private output|private input|private token|private-location/);
        expect(recorded).toContain('<redacted>');
        expect(recorded).toContain('<circular>');
        globalThis.logger.warn('x'.repeat(300000));
        expect(globalThis.storedLogs.length).toBeLessThanOrEqual(256 * 1024);
    } finally {
        warning.mockRestore();
        error.mockRestore();
    }
});
jest.mock('../submission', () => ({ getSubmissionManager: () => undefined }));

test('inline comparison snapshots do not expose expected output in exported logs', () => {
    const value = sanitizeDiagnosticText(
        JSON.stringify({
            expectedOutput: 'private expected output\nnext line',
            checkerId: 'wcmp',
        }),
    );
    expect(value).not.toContain('private expected output');
    expect(JSON.parse(value)).toEqual({
        expectedOutput: '<redacted>',
        checkerId: 'wcmp',
    });
});
