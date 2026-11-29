import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { once } from 'events';
import { WebSocket, WebSocketServer } from 'ws';
import { WindowBroker } from '../windows/WindowBroker';
import { BROWSER_EXTENSION_ORIGIN, browserBridgeToken } from '../windows/BrowserIdentity';
import { Inbox } from './helpers/socketInbox';
import type {
    ClientMessage,
    ServerMessage,
    SubmissionRequest,
    SubmissionEvent,
} from '@cph/protocol';

const request = (
    id: string,
    sourceCode = 'private source',
): SubmissionRequest => ({
    protocolVersion: 1,
    jobId: id,
    oj: 'codeforces',
    problem: { id: '1A', url: 'https://codeforces.com/contest/1/problem/A' },
    sourceCode,
    sourceHash: 'a'.repeat(64),
    language: 'cpp',
    createdAt: new Date().toISOString(),
});
const event = (
    jobId: string,
    state: SubmissionEvent['state'],
    submissionId?: string,
): SubmissionEvent => ({
    protocolVersion: 1,
    jobId,
    sequence: 1,
    state,
    submissionId,
    timestamp: new Date().toISOString(),
});

describe('Concurrent VS Code window routing', () => {
    let broker: WindowBroker;
    let port: number;
    const secret = 'b'.repeat(64);
    const browserToken = browserBridgeToken(secret);
    let clients: WebSocket[];
    let servers: http.Server[];
    let socketServers: WebSocketServer[];
    let errorLog: jest.SpyInstance;

    async function makeWindow(
        focused = false,
        id = crypto.randomUUID(),
        busyHandshakes = 0,
    ) {
        const requests: Array<{ path: string; body: string }> = [];
        const server = http.createServer(async (req, res) => {
            let body = '';
            for await (const chunk of req) body += chunk;
            requests.push({ path: req.url ?? '', body });
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ windowId: id, ok: true }));
        });
        const wss = new WebSocketServer({ noServer: true });
        const inboxes: Inbox<ClientMessage>[] = [];
        wss.on('connection', (socket) => {
            if (busyHandshakes > 0) {
                busyHandshakes--;
                socket.close(
                    1013,
                    'Fixture previous browser transport is closing',
                );
                return;
            }
            inboxes.push(new Inbox<ClientMessage>(socket));
            socket.send(
                JSON.stringify({
                    type: 'hello',
                    protocolVersion: 1,
                    connected: true,
                }),
            );
        });
        server.on('upgrade', (req, socket, head) => {
            if (
                new URL(req.url ?? '', 'http://127.0.0.1').searchParams.get(
                    'token',
                ) !== browserToken
            ) {
                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
                socket.destroy();
                return;
            }
            wss.handleUpgrade(req, socket, head, (ws) =>
                wss.emit('connection', ws),
            );
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string')
            throw new Error('Missing fake window address');
        servers.push(server);
        socketServers.push(wss);
        const control = new WebSocket(
            `ws://127.0.0.1:${port}/cph-window/control`,
            {
                headers: { authorization: `Bearer ${secret}` },
            },
        );
        clients.push(control);
        const registration = new Inbox<{
            type: 'registered';
            brokerVersion: number;
        }>(control);
        await once(control, 'open');
        registration.send({
            type: 'register',
            id,
            port: address.port,
            title: id,
            focused,
        });
        await registration.take('registered');
        return {
            id,
            port: address.port,
            control,
            requests,
            upstream: async () => {
                for (let i = 0; i < 300; i++) {
                    const current = inboxes[inboxes.length - 1];
                    if (current?.socket.readyState === WebSocket.OPEN)
                        return current;
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }
                throw new Error('No window transport');
            },
        };
    }

    async function browser() {
        const socket = new WebSocket(
            `ws://127.0.0.1:${port}/cph-submit/ws`,
            { origin: BROWSER_EXTENSION_ORIGIN },
        );
        clients.push(socket);
        const inbox = new Inbox<ServerMessage>(socket);
        await once(socket, 'open');
        return inbox;
    }

    async function post(body: unknown) {
        return new Promise<{ status: number; body: string }>(
            (resolve, reject) => {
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
                        res.on('data', (chunk) => (body += chunk));
                        res.on('end', () =>
                            resolve({ status: res.statusCode ?? 0, body }),
                        );
                    },
                );
                req.on('error', reject);
                req.end(JSON.stringify(body));
            },
        );
    }

    beforeEach(async () => {
        clients = [];
        servers = [];
        socketServers = [];
        errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
        broker = new WindowBroker(secret, 5000, async () => true);
        await broker.listen(0);
        const address = broker.server.address();
        if (!address || typeof address === 'string')
            throw new Error('No broker port');
        port = address.port;
    });
    afterEach(async () => {
        for (const socket of clients) socket.terminate();
        for (const wss of socketServers) {
            for (const socket of wss.clients) socket.terminate();
            wss.close();
        }
        broker.dispose();
        await Promise.all(
            servers.map(
                (server) =>
                    new Promise<void>((resolve) =>
                        server.close(() => resolve()),
                    ),
            ),
        );
        errorLog.mockRestore();
    });

    test('identical local job IDs cannot cross workspaces; events and parse replies return to their owner', async () => {
        const a = await makeWindow(true),
            b = await makeWindow();
        const chrome = await browser();
        const left = await a.upstream(),
            right = await b.upstream();
        left.send({
            type: 'submit_request',
            protocolVersion: 1,
            request: request('same-id', 'SOURCE_A'),
        });
        right.send({
            type: 'submit_request',
            protocolVersion: 1,
            request: request('same-id', 'SOURCE_B'),
        });
        const first = await chrome.take('submit_request'),
            second = await chrome.take('submit_request');
        expect(new Set([first.request.jobId, second.request.jobId])).toEqual(
            new Set([`${a.id}:same-id`, `${b.id}:same-id`]),
        );
        chrome.send({
            type: 'event',
            protocolVersion: 1,
            event: event(`${b.id}:same-id`, 'submitted', '202'),
        });
        expect((await right.take('event')).event).toMatchObject({
            jobId: 'same-id',
            submissionId: '202',
        });
        expect(left.messages.some((message) => message.type === 'event')).toBe(
            false,
        );
        left.send({
            type: 'parse_request',
            protocolVersion: 1,
            requestId: 'parse',
        });
        right.send({
            type: 'parse_request',
            protocolVersion: 1,
            requestId: 'parse',
        });
        await chrome.take('parse_request');
        await chrome.take('parse_request');
        chrome.send({
            type: 'parse_result',
            protocolVersion: 1,
            requestId: `${a.id}:parse`,
            ok: false,
            error: 'only A',
        });
        expect(await left.take('parse_result')).toMatchObject({
            requestId: 'parse',
            error: 'only A',
        });
        expect(
            right.messages.some((message) => message.type === 'parse_result'),
        ).toBe(false);
        left.send({
            type: 'contest_request',
            protocolVersion: 1,
            requestId: 'contest',
            contest: {
                oj: 'atcoder',
                contestId: 'abc350',
                url: 'https://atcoder.jp/contests/abc350/tasks',
            },
        });
        expect(await chrome.take('contest_request')).toMatchObject({
            requestId: `${a.id}:contest`,
        });
        chrome.send({
            type: 'contest_result',
            protocolVersion: 1,
            requestId: `${a.id}:contest`,
            ok: false,
            error: 'contest only A',
        });
        expect(await left.take('contest_result')).toMatchObject({
            requestId: 'contest',
            error: 'contest only A',
        });
    });

    test('resume sends source only to its owner and rejects closed/legacy owners', async () => {
        const a = await makeWindow(),
            b = await makeWindow();
        const chrome = await browser();
        const left = await a.upstream(),
            right = await b.upstream();
        chrome.send({
            type: 'resume',
            protocolVersion: 1,
            jobs: [
                {
                    request: request(`${a.id}:one`, 'SOURCE_A'),
                    events: [event(`${a.id}:one`, 'submitted', '101')],
                },
            ],
        });
        expect((await left.take('resume')).jobs[0]).toMatchObject({
            request: { jobId: 'one', sourceCode: 'SOURCE_A' },
            events: [{ jobId: 'one' }],
        });
        expect(
            right.messages.some((message) => message.type === 'resume'),
        ).toBe(false);
        a.control.close();
        expect(await chrome.take('stop_tracking')).toMatchObject({
            jobId: `${a.id}:one`,
            submissionId: '101',
        });
        chrome.send({
            type: 'resume',
            protocolVersion: 1,
            jobs: [
                {
                    request: request(`${a.id}:one`, 'SOURCE_A'),
                    events: [event(`${a.id}:one`, 'submitted', '101')],
                },
                {
                    request: request('legacy-job', 'OLD_SOURCE'),
                    events: [event('legacy-job', 'submitted', '77')],
                },
            ],
        });
        await chrome.take('stop_tracking');
        await chrome.take('stop_tracking');
        expect(
            right.messages.some((message) => message.type === 'resume'),
        ).toBe(false);
        expect(chrome.socket.readyState).toBe(WebSocket.OPEN);
    });

    test('closing the first window cancels only its unsubmitted job; the second keeps working', async () => {
        const a = await makeWindow(true),
            b = await makeWindow();
        const chrome = await browser();
        const left = await a.upstream(),
            right = await b.upstream();
        left.send({
            type: 'submit_request',
            protocolVersion: 1,
            request: request('unsubmitted'),
        });
        right.send({
            type: 'submit_request',
            protocolVersion: 1,
            request: request('survivor'),
        });
        await chrome.take('submit_request');
        await chrome.take('submit_request');
        a.control.close();
        expect(await chrome.take('cancel')).toMatchObject({
            jobId: `${a.id}:unsubmitted`,
        });
        chrome.send({
            type: 'event',
            protocolVersion: 1,
            event: event(`${b.id}:survivor`, 'accepted', '42'),
        });
        expect((await right.take('event')).event).toMatchObject({
            jobId: 'survivor',
            state: 'accepted',
        });
        expect(chrome.socket.readyState).toBe(WebSocket.OPEN);
    });

    test('browser imports follow focus, pin Companion batches, and reject ambiguity', async () => {
        const a = await makeWindow(),
            b = await makeWindow();
        expect((await post({ name: 'ambiguous' })).status).toBe(409);
        a.control.send(JSON.stringify({ type: 'focus', focused: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        const task = { name: 'one', batch: { id: 'batch', size: 2 } };
        expect(JSON.parse((await post(task)).body).windowId).toBe(a.id);
        b.control.send(JSON.stringify({ type: 'focus', focused: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(JSON.parse((await post(task)).body).windowId).toBe(a.id);
        expect(
            JSON.parse((await post({ name: 'independent' })).body).windowId,
        ).toBe(b.id);
        expect(a.requests).toHaveLength(2);
        expect(b.requests).toHaveLength(1);
        a.control.close();
        await new Promise((resolve) => setTimeout(resolve, 30));
        const closedBatch = await post(task);
        expect(closedBatch.status).toBe(409);
        expect(JSON.parse(closedBatch.body).error).toBe('batch_owner_closed');
        expect(b.requests).toHaveLength(1);
    });

    test('a later VS Code window joins an already connected browser', async () => {
        const a = await makeWindow(true);
        const chrome = await browser();
        const first = await a.upstream();
        const b = await makeWindow();
        const second = await b.upstream();
        second.send({
            type: 'submit_request',
            protocolVersion: 1,
            request: request('later'),
        });
        expect((await chrome.take('submit_request')).request.jobId).toBe(
            `${b.id}:later`,
        );
        chrome.send({
            type: 'ack',
            protocolVersion: 1,
            jobId: `${b.id}:later`,
        });
        expect(await second.take('ack')).toMatchObject({ jobId: 'later' });
        expect(first.messages.some((message) => message.type === 'ack')).toBe(
            false,
        );
    });

    test('a broker restart routes confirmed replay back to the surviving window only', async () => {
        const a = await makeWindow(true),
            b = await makeWindow();
        const oldBrowser = await browser();
        const first = await a.upstream(),
            second = await b.upstream();
        const socketClosed = once(oldBrowser.socket, 'close');
        const firstClosed = once(first.socket, 'close');
        const secondClosed = once(second.socket, 'close');
        const serverClosed = once(broker.server, 'close');
        broker.dispose();
        await Promise.all([
            socketClosed,
            firstClosed,
            secondClosed,
            serverClosed,
        ]);
        broker = new WindowBroker(secret, 5000, async () => true);
        await broker.listen(0);
        const address = broker.server.address();
        if (!address || typeof address === 'string')
            throw new Error('No restarted broker');
        port = address.port;
        for (const item of [a, b]) {
            const control = new WebSocket(
                `ws://127.0.0.1:${port}/cph-window/control`,
                {
                    headers: { authorization: `Bearer ${secret}` },
                },
            );
            clients.push(control);
            const registration = new Inbox<{
                type: 'registered';
                brokerVersion: number;
            }>(control);
            await once(control, 'open');
            registration.send({
                type: 'register',
                id: item.id,
                port: item.port,
                title: item.id,
                focused: false,
            });
            await registration.take('registered');
        }
        const chrome = await browser();
        const restoredA = await a.upstream(),
            restoredB = await b.upstream();
        chrome.send({
            type: 'resume',
            protocolVersion: 1,
            jobs: [
                {
                    request: request(`${a.id}:existing`, 'ONLY_A'),
                    events: [event(`${a.id}:existing`, 'submitted', '19')],
                },
            ],
        });
        expect((await restoredA.take('resume')).jobs[0].request).toMatchObject({
            jobId: 'existing',
            sourceCode: 'ONLY_A',
        });
        expect(
            restoredB.messages.some((message) => message.type === 'resume'),
        ).toBe(false);
    });

    test('browser reconnection preserves each window identity and isolates replay', async () => {
        const a = await makeWindow(true),
            b = await makeWindow();
        const oldBrowser = await browser();
        const first = await a.upstream(),
            second = await b.upstream();
        const closed = [
            once(oldBrowser.socket, 'close'),
            once(first.socket, 'close'),
            once(second.socket, 'close'),
        ];
        oldBrowser.socket.close();
        await Promise.all(closed);

        const chrome = await browser();
        const restoredA = await a.upstream(),
            restoredB = await b.upstream();
        chrome.send({
            type: 'resume',
            protocolVersion: 1,
            jobs: [
                {
                    request: request(`${a.id}:same`, 'SOURCE_A'),
                    events: [event(`${a.id}:same`, 'submitted', '101')],
                },
                {
                    request: request(`${b.id}:same`, 'SOURCE_B'),
                    events: [event(`${b.id}:same`, 'queued')],
                },
            ],
        });
        expect((await restoredA.take('resume')).jobs).toMatchObject([
            { request: { jobId: 'same', sourceCode: 'SOURCE_A' } },
        ]);
        expect((await restoredB.take('resume')).jobs).toMatchObject([
            { request: { jobId: 'same', sourceCode: 'SOURCE_B' } },
        ]);
        b.control.close();
        expect(await chrome.take('cancel')).toMatchObject({
            jobId: `${b.id}:same`,
        });
        chrome.send({
            type: 'event',
            protocolVersion: 1,
            event: event(`${a.id}:same`, 'accepted', '101'),
        });
        expect((await restoredA.take('event')).event).toMatchObject({
            jobId: 'same',
            submissionId: '101',
        });
        expect(chrome.socket.readyState).toBe(WebSocket.OPEN);
    });

    test('closing the last window releases the public listener after the idle grace period', async () => {
        const a = await makeWindow(true);
        const chrome = await browser();
        const browserClosed = once(chrome.socket, 'close');
        const serviceClosed = once(broker.server, 'close');
        a.control.close();
        await browserClosed;
        await serviceClosed;
        expect(broker.server.listening).toBe(false);
    }, 10000);

    test('browser reconnect waits for a busy window before replaying its confirmed jobs', async () => {
        await makeWindow(true);
        const b = await makeWindow(false, crypto.randomUUID(), 1);
        const chrome = await browser();
        chrome.send({
            type: 'resume',
            protocolVersion: 1,
            jobs: [
                {
                    request: request(`${b.id}:busy-owner`, 'ONLY_B'),
                    events: [event(`${b.id}:busy-owner`, 'submitted', '88')],
                },
            ],
        });
        const upstream = await b.upstream();
        expect((await upstream.take('resume')).jobs[0]).toMatchObject({
            request: { jobId: 'busy-owner', sourceCode: 'ONLY_B' },
            events: [{ jobId: 'busy-owner', submissionId: '88' }],
        });
        expect(
            chrome.messages.some((message) => message.type === 'stop_tracking'),
        ).toBe(false);
    });

    test('a competing broker cannot take over an occupied port', async () => {
        const contender = new WindowBroker(secret, 5000, async () => true);
        await expect(contender.listen(port)).rejects.toMatchObject({
            code: 'EADDRINUSE',
        });
        expect(broker.server.listening).toBe(true);
    });

    test('the standalone broker entry serves two windows and survives the first leaving', async () => {
        const directory = fs.mkdtempSync(
            path.join(os.tmpdir(), 'excph-broker-entry-'),
        );
        const keyFile = path.join(directory, 'key');
        fs.writeFileSync(keyFile, secret, { mode: 0o600 });
        const brokerClosed = once(broker.server, 'close');
        broker.dispose();
        await brokerClosed;
        const child = spawn(
            process.execPath,
            [
                path.resolve(__dirname, '..', 'windows', 'brokerMain.js'),
                keyFile,
                String(port),
            ],
            { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
        );
        let stderr = '';
        let stdout = '';
        child.stdout.on('data', (data: Buffer) => (stdout += data.toString()));
        child.stderr.on('data', (data: Buffer) => (stderr += data.toString()));
        try {
            let ready = false;
            for (let attempt = 0; attempt < 60 && !ready; attempt++) {
                if (child.exitCode !== null) throw new Error(`Broker exited: ${stderr}`);
                ready = await new Promise<boolean>((resolve) => {
                    const req = http.get(`http://127.0.0.1:${port}/cph-window/health`, { agent: false }, (res) => {
                        res.resume();
                        resolve(res.statusCode === 200);
                    });
                    req.on('error', () => resolve(false));
                    req.setTimeout(300, () => { req.destroy(); resolve(false); });
                });
                if (!ready) await new Promise(resolve => setTimeout(resolve, 40));
            }
            expect(ready).toBe(true);
            const a = await makeWindow(true),
                b = await makeWindow();
            const chrome = await browser();
            const second = await b.upstream();
            a.control.close();
            await new Promise((resolve) => setTimeout(resolve, 30));
            second.send({
                type: 'submit_request',
                protocolVersion: 1,
                request: request('standalone'),
            });
            expect((await chrome.take('submit_request')).request.jobId).toBe(
                `${b.id}:standalone`,
            );
            expect(child.exitCode).toBeNull();
            expect(stderr).toBe('');
            expect(stdout).toBe('');
        } finally {
            if (child.exitCode === null) {
                const closed = once(child, 'close');
                child.kill();
                await closed;
            }
            fs.rmSync(directory, { recursive: true, force: true });
        }
    }, 15000);

    test('registration secrets and fixed browser origins are required', async () => {
        await makeWindow();
        const badControl = new WebSocket(
            `ws://127.0.0.1:${port}/cph-window/control`,
        );
        clients.push(badControl);
        await expect(once(badControl, 'open')).rejects.toThrow('403');
        const badBrowser = new WebSocket(
            `ws://127.0.0.1:${port}/cph-submit/ws?token=wrong`,
            { origin: `chrome-extension://${'a'.repeat(32)}` },
        );
        clients.push(badBrowser);
        await expect(once(badBrowser, 'open')).rejects.toThrow('403');
        const status = await new Promise<number>((resolve, reject) => {
            const req = http.get(
                `http://127.0.0.1:${port}/cph-window/health`,
                { headers: { Origin: 'https://example.com' } },
                (res) => {
                    res.resume();
                    resolve(res.statusCode ?? 0);
                },
            );
            req.on('error', reject);
        });
        expect(status).toBe(403);
    });

    test('the pinned extension origin cannot bypass OS account isolation', async () => {
        broker.dispose();
        broker = new WindowBroker(secret, 5000, async () => false);
        await broker.listen(0);
        const address = broker.server.address();
        if (!address || typeof address === 'string') throw new Error('No broker port.');
        port = address.port;
        await makeWindow();
        const blocked = new WebSocket(
            `ws://127.0.0.1:${port}/cph-submit/ws`,
            { origin: BROWSER_EXTENSION_ORIGIN },
        );
        clients.push(blocked);
        await expect(once(blocked, 'open')).rejects.toThrow('403');
    });

    test('invalidated bridge credentials close the shared browser connection', async () => {
        const a = await makeWindow(true);
        const chrome = await browser();
        const upstream = await a.upstream();
        const closed = once(chrome.socket, 'close');
        upstream.socket.close(4001, 'Bridge credentials changed');
        expect((await closed)[0]).toBe(4001);
    });
});
