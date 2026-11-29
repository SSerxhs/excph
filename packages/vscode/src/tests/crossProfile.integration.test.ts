import * as vscode from 'vscode';
import crypto from 'crypto';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { once } from 'events';
import { WebSocket } from 'ws';
import type { ServerMessage, SubmissionRequest } from '@cph/protocol';
import { SubmissionManager } from '../submission/SubmissionManager';
import { WindowBroker } from '../windows/WindowBroker';
import { WindowClient } from '../windows/WindowClient';
import { UserServiceState } from '../windows/UserServiceState';
import { BROWSER_EXTENSION_ORIGIN, browserBridgeToken } from '../windows/BrowserIdentity';
import { Inbox } from './helpers/socketInbox';

jest.mock(
    'vscode',
    () => ({
        Uri: { file: (fsPath: string) => ({ fsPath }) },
        StatusBarAlignment: { Left: 1 },
        workspace: { name: 'fixture' },
        window: {
            state: { focused: false },
            onDidChangeWindowState: (
                listener: (state: { focused: boolean }) => void,
            ) => {
                mockFocusListeners.push(listener);
                return {
                    dispose: () => {
                        const index = mockFocusListeners.indexOf(listener);
                        if (index >= 0) mockFocusListeners.splice(index, 1);
                    },
                };
            },
            createStatusBarItem: () => ({
                show() {},
                dispose() {},
                text: '',
                tooltip: '',
            }),
            showInformationMessage: (...args: unknown[]) =>
                mockApproval(...args),
            showErrorMessage: (...args: unknown[]) => mockError(...args),
        },
    }),
    { virtual: true },
);
jest.mock('../extension', () => ({ getJudgeViewProvider: () => undefined }));

const mockFocusListeners: Array<(state: { focused: boolean }) => void> = [];
const mockApproval = jest.fn<Promise<string | undefined>, unknown[]>(
    async () => '允许',
);
const mockError = jest.fn();

class MemoryMemento implements vscode.Memento {
    private readonly values = new Map<string, unknown>();
    keys(): string[] {
        return [...this.values.keys()];
    }
    get<T>(key: string): T | undefined;
    get<T>(key: string, fallback: T): T;
    get<T>(key: string, fallback?: T): T | undefined {
        return this.values.has(key) ? (this.values.get(key) as T) : fallback;
    }
    async update(key: string, value: unknown): Promise<void> {
        this.values.set(key, value);
    }
}

const request = (sourceCode: string): SubmissionRequest => ({
    protocolVersion: 1,
    jobId: 'same-local-id',
    oj: 'codeforces',
    problem: { id: '1A', url: 'https://codeforces.com/contest/1/problem/A' },
    sourceCode,
    sourceHash: crypto.createHash('sha256').update(sourceCode).digest('hex'),
    language: 'cpp',
    createdAt: new Date().toISOString(),
});

const waitFor = async (condition: () => boolean | Promise<boolean>) => {
    for (let attempt = 0; attempt < 300; attempt++) {
        if (await condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Cross-Profile fixture did not reach the expected state.');
};

describe('Real managers and clients across isolated VS Code Profiles', () => {
    let directory: string;
    let userDirectory: string;
    let broker: WindowBroker;
    let port: number;
    let managers: SubmissionManager[];
    let clients: WindowClient[];
    let servers: http.Server[];
    let sockets: WebSocket[];
    let errorLog: jest.SpyInstance;

    async function post(
        body: unknown,
    ): Promise<{ status: number; profile?: string }> {
        return new Promise((resolve, reject) => {
            const req = http.request(
                {
                    hostname: '127.0.0.1',
                    port,
                    path: '/',
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                },
                (res) => {
                    let body = '';
                    res.on('data', (data) => {
                        body += data.toString();
                    });
                    res.on('end', () =>
                        resolve({
                            status: res.statusCode ?? 0,
                            ...JSON.parse(body),
                        }),
                    );
                    res.on('error', reject);
                },
            );
            req.on('error', reject);
            req.end(JSON.stringify(body));
        });
    }

    async function makeWindow(profile: string, register = true) {
        const state = new UserServiceState(userDirectory);
        const context = {
            workspaceState: new MemoryMemento(),
            globalStorageUri: vscode.Uri.file(
                path.join(directory, 'profiles', profile),
            ),
            extensionUri: vscode.Uri.file(path.resolve(__dirname, '..', '..')),
            secrets: {
                get: jest.fn(() => {
                    throw new Error(
                        'Profile-local secrets must not authorize the shared service.',
                    );
                }),
            },
        };
        const server = http.createServer((req, res) => {
            void manager
                .handleHttp(req, res)
                .then((handled) => {
                    if (handled) return;
                    req.resume();
                    res.setHeader('content-type', 'application/json');
                    res.end(JSON.stringify({ profile }));
                })
                .catch((error: Error) => {
                    res.writeHead(500);
                    res.end(JSON.stringify({ error: error.message }));
                });
        });
        const manager = new SubmissionManager(context, server, state);
        managers.push(manager);
        servers.push(server);
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string')
            throw new Error('No private window port.');
        let focus: (focused: boolean) => void = () => {
            throw new Error(
                'An unregistered fixture window cannot be focused.',
            );
        };
        if (register) {
            const client = new WindowClient(context, address.port, state, port);
            const listener = mockFocusListeners[mockFocusListeners.length - 1];
            focus = (focused) => listener({ focused });
            clients.push(client);
            await client.start();
            await waitFor(async () => {
                focus(true);
                return (
                    (await post({ name: 'registration probe' })).profile ===
                    profile
                );
            });
        }
        return { context, state, manager, focus, server };
    }

    async function browser(origin = BROWSER_EXTENSION_ORIGIN) {
        const socket = new WebSocket(
            `ws://127.0.0.1:${port}/cph-submit/ws`,
            { origin },
        );
        sockets.push(socket);
        const inbox = new Inbox<ServerMessage>(socket);
        await once(socket, 'open');
        return inbox;
    }

    async function bridgeCredential(manager: SubmissionManager) {
        const token = browserBridgeToken(await new UserServiceState(userDirectory).registrationSecret());
        expect(await manager.isAuthorized(token)).toBe(true);
        return token;
    }

    beforeEach(async () => {
        jest.clearAllMocks();
        mockApproval.mockResolvedValue('允许');
        mockFocusListeners.length = 0;
        globalThis.logger = {
            error: jest.fn(),
            log: jest.fn(),
            warn: jest.fn(),
        };
        errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
        managers = [];
        clients = [];
        servers = [];
        sockets = [];
        directory = fs.mkdtempSync(
            path.join(os.tmpdir(), 'excph-cross-profile-'),
        );
        userDirectory = path.join(directory, 'shared-user-service');
        const state = new UserServiceState(userDirectory);
        broker = new WindowBroker(await state.registrationSecret(), 5000, async () => true);
        await broker.listen(0);
        const address = broker.server.address();
        if (!address || typeof address === 'string')
            throw new Error('No broker port.');
        port = address.port;
    });
    afterEach(async () => {
        for (const socket of sockets) socket.terminate();
        for (const client of clients) client.dispose();
        const closed = servers
            .filter((server) => server.listening)
            .map((server) => once(server, 'close'));
        for (const manager of managers) manager.dispose();
        broker.dispose();
        await Promise.all(closed);
        errorLog.mockRestore();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    test('automatic browser connection serves independent Profiles without crossing job identities', async () => {
        const a = await makeWindow('profile-a'),
            b = await makeWindow('profile-b');
        expect(a.context.globalStorageUri.fsPath).not.toBe(
            b.context.globalStorageUri.fsPath,
        );
        const token = await bridgeCredential(a.manager);
        expect(await b.manager.hasPairedBrowser()).toBe(true);
        expect(await b.manager.isAuthorized(token)).toBe(true);
        const chrome = await browser();
        await waitFor(
            () =>
                a.manager.hasConnectedBrowser() &&
                b.manager.hasConnectedBrowser(),
        );
        a.manager.enqueue(request('SOURCE_A'));
        b.manager.enqueue(request('SOURCE_B'));
        const incoming = [
            await chrome.take('submit_request'),
            await chrome.take('submit_request'),
        ];
        const routedB = incoming.find(
            (message) => message.request.sourceCode === 'SOURCE_B',
        );
        if (!routedB) throw new Error('Window B did not receive a route.');
        expect(
            new Set(incoming.map((message) => message.request.jobId)).size,
        ).toBe(2);
        for (const [index, state] of (
            ['dispatched', 'submitted'] as const
        ).entries())
            chrome.send({
                type: 'event',
                protocolVersion: 1,
                event: {
                    protocolVersion: 1,
                    jobId: routedB.request.jobId,
                    sequence: index + 1,
                    state,
                    submissionId: state === 'submitted' ? '202' : undefined,
                    timestamp: new Date().toISOString(),
                },
            });
        await waitFor(() => b.manager.history()[0]?.submissionId === '202');
        expect(
            a.manager.history().some((item) => item.submissionId === '202'),
        ).toBe(false);
        expect(b.manager.history()[0].jobId).toBe('same-local-id');
        expect(a.context.secrets.get).not.toHaveBeenCalled();
        expect(b.context.secrets.get).not.toHaveBeenCalled();
        expect(fs.existsSync(a.context.globalStorageUri.fsPath)).toBe(false);
        expect(mockApproval).not.toHaveBeenCalled();
    });

    test('browser imports use last focus across Profiles while a parse command stays with its originating window', async () => {
        const a = await makeWindow('profile-a'),
            b = await makeWindow('profile-b');
        const chrome = await browser();
        a.focus(true);
        await waitFor(
            async () => (await post({ name: 'A' })).profile === 'profile-a',
        );
        b.focus(true);
        await waitFor(
            async () => (await post({ name: 'B' })).profile === 'profile-b',
        );
        const parsed = a.manager.requestParse();
        const rejected = expect(parsed).rejects.toThrow(
            'Only the requesting window',
        );
        const message = await chrome.take('parse_request');
        chrome.send({
            type: 'parse_result',
            protocolVersion: 1,
            requestId: message.requestId,
            ok: false,
            error: 'Only the requesting window',
        });
        await rejected;
    });

    test('invalidated connection credentials cancel queued jobs without replay on reconnect', async () => {
        const a = await makeWindow('profile-a');
        const b = await makeWindow('profile-b', false);
        const chrome = await browser();
        a.manager.enqueue(request('QUEUED_SOURCE'));
        await chrome.take('submit_request');
        const disconnected = once(chrome.socket, 'close');
        b.state.setBrowserTokenHash(undefined);
        expect((await disconnected)[0]).toBe(4001);
        await waitFor(() => !a.manager.hasConnectedBrowser());
        expect(await b.manager.hasPairedBrowser()).toBe(false);
        expect(a.manager.history()[0].state).toBe('cancelled');
        const next = await browser();
        await waitFor(() => a.manager.hasConnectedBrowser());
        expect(
            next.messages.some((message) => message.type === 'submit_request'),
        ).toBe(false);
    });

    test('browser hello does not replay a submission stopped for user action', async () => {
        const a = await makeWindow('profile-a');
        const chrome = await browser();
        await waitFor(() => a.manager.hasConnectedBrowser());
        a.manager.enqueue(request('VERIFY_SOURCE'));
        const incoming = await chrome.take('submit_request');
        chrome.send({
            type: 'commit_check',
            protocolVersion: 1,
            jobId: incoming.request.jobId,
            nonce: 'before-action',
        });
        expect((await chrome.take('commit_check_result')).ok).toBe(true);
        chrome.send({
            type: 'event',
            protocolVersion: 1,
            event: {
                protocolVersion: 1,
                jobId: incoming.request.jobId,
                sequence: 1,
                state: 'dispatched',
                timestamp: new Date().toISOString(),
            },
        });
        chrome.send({
            type: 'event',
            protocolVersion: 1,
            event: {
                protocolVersion: 1,
                jobId: incoming.request.jobId,
                sequence: 2,
                state: 'needs_user_action',
                timestamp: new Date().toISOString(),
                error: {
                    code: 'user_action_required',
                    message: 'Verification required.',
                    retryable: true,
                },
            },
        });
        await waitFor(() =>
            a.manager
                .history()
                .some(
                    (item) =>
                        item.jobId === 'same-local-id' &&
                        item.state === 'needs_user_action',
                ),
        );
        chrome.send({
            type: 'commit_check',
            protocolVersion: 1,
            jobId: incoming.request.jobId,
            nonce: 'after-action-required',
        });
        expect((await chrome.take('commit_check_result')).ok).toBe(false);
        const queued = { ...request('OTHER_SOURCE'), jobId: 'other-local-id' };
        a.manager.enqueue(queued, Date.now() + 1_000);
        expect((await chrome.take('submit_request')).request.sourceCode).toBe(
            queued.sourceCode,
        );
        chrome.send({ type: 'hello', protocolVersion: 1, lastSequences: {} });
        expect((await chrome.take('submit_request')).request.sourceCode).toBe(
            queued.sourceCode,
        );
        expect(
            chrome.messages.some(
                (message) => message.type === 'submit_request',
            ),
        ).toBe(false);
    });

    test('unrelated extensions cannot connect and legacy Profile grants are ignored', async () => {
        const a = await makeWindow('profile-a');
        expect(await a.manager.hasPairedBrowser()).toBe(false);
        await expect(browser(`chrome-extension://${'a'.repeat(32)}`)).rejects.toThrow(
            '403',
        );
        expect(a.context.secrets.get).not.toHaveBeenCalled();
    });

    test('closing a window during the internal handshake cannot leave a late credential', async () => {
        const a = await makeWindow('profile-a', false);
        let finish!: (choice: string) => void;
        jest.spyOn(a.state, 'registrationSecret').mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                }),
        );
        const approval = a.manager.isAuthorized(browserBridgeToken('1'.repeat(64)));
        const rejected = expect(approval).rejects.toThrow(
            '窗口服务已停止',
        );
        const closed = once(a.server, 'close');
        a.manager.dispose();
        finish('1'.repeat(64));
        await rejected;
        await closed;
        expect(a.state.browserTokenHash()).toBeUndefined();
    });

    test('corrupt shared authorization fails closed and reports an explicit error', async () => {
        const a = await makeWindow('profile-a'),
            b = await makeWindow('profile-b');
        const chrome = await browser();
        const disconnected = once(chrome.socket, 'close');
        fs.writeFileSync(
            a.state.browserTokenFile,
            'invalid-fixture-authorization',
        );
        await disconnected;
        await waitFor(
            () =>
                !a.manager.hasConnectedBrowser() &&
                !b.manager.hasConnectedBrowser(),
        );
        expect(await a.manager.isAuthorized('anything')).toBe(false);
        expect(mockError).toHaveBeenCalledWith(
            expect.stringContaining('共享授权状态不可用'),
        );
    });
});
