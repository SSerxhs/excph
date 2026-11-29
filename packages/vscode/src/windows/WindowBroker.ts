import http from 'http';
import crypto from 'crypto';
import { BROWSER_EXTENSION_ORIGIN, browserBridgeToken } from './BrowserIdentity';
import { isSameOsUserPeer } from './LocalPeerIdentity';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
    PROTOCOL_VERSION,
    type ClientMessage,
    type ServerMessage,
} from '@cph/protocol';

export const BROKER_VERSION = 3;
const MAX_PAYLOAD = 16 * 1024 * 1024;
type WindowInfo = {
    id: string;
    port: number;
    title: string;
    control: WebSocket;
    alive: boolean;
    jobs: Map<string, { submissionId?: string; expiresAt: number }>;
};
type Browser = {
    token: string;
    socket?: WebSocket;
    upstreams: Map<string, WebSocket>;
    pending: ServerMessage[];
    pendingBytes: number;
    closed: boolean;
};

const encode = (owner: string, id: string) => `${owner}:${id}`;
const decode = (id: string): { owner: string; id: string } | undefined => {
    if (typeof id !== 'string') return undefined;
    const index = id.indexOf(':');
    return index > 0
        ? { owner: id.slice(0, index), id: id.slice(index + 1) }
        : undefined;
};
const write = (socket: WebSocket | undefined, message: unknown) => {
    if (socket?.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(message));
};
export const isLocalCompanionRequest = (req: http.IncomingMessage) => {
    const origin = req.headers.origin;
    return (
        (req.socket.remoteAddress === '127.0.0.1' ||
            req.socket.remoteAddress === '::ffff:127.0.0.1') &&
        /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '') &&
        (!origin || /^(chrome|moz)-extension:\/\/[a-z0-9-]+$/i.test(origin))
    );
};
const equal = (a: string, b: string) => {
    const x = Buffer.from(a),
        y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** One local browser connection, isolated job/request namespaces per window. */
export class WindowBroker {
    readonly server = http.createServer((req, res) => {
        void this.handleHttp(req, res).catch((error) => {
            console.error('exCPH broker HTTP error:', error.message);
            if (!res.headersSent)
                this.json(res, 502, { error: 'window_unavailable' });
            else res.destroy();
        });
    });
    private readonly wss = new WebSocketServer({
        noServer: true,
        maxPayload: MAX_PAYLOAD,
    });
    private readonly windows = new Map<string, WindowInfo>();
    private readonly batches = new Map<
        string,
        { windowId: string; expires: number }
    >();
    private browser?: Browser;
    private activeWindow?: string;
    private parseOwner?: string;
    private heartbeat: NodeJS.Timeout;
    private idleTimer?: NodeJS.Timeout;
    private disposed = false;
    private peerCheckPending = false;

    constructor(
        private readonly secret: string,
        private readonly idleMs = 5_000,
        private readonly sameUserPeer = isSameOsUserPeer,
    ) {
        this.server.on('upgrade', (req, socket, head) => {
            void this.upgrade(req, socket, head).catch((error) => {
                console.error('exCPH broker upgrade error:', error.message);
                socket.destroy();
            });
        });
        this.heartbeat = setInterval(() => {
            for (const item of this.windows.values()) {
                if (!item.alive) {
                    item.control.terminate();
                    continue;
                }
                item.alive = false;
                item.control.ping();
                for (const [id, job] of item.jobs) {
                    if (job.expiresAt > Date.now()) continue;
                    if (this.browser)
                        this.orphan(
                            this.browser,
                            encode(item.id, id),
                            job.submissionId,
                        );
                    item.jobs.delete(id);
                }
            }
            for (const [id, batch] of this.batches)
                if (batch.expires < Date.now()) this.batches.delete(id);
        }, 10_000);
        this.scheduleIdle();
    }

    listen(port: number): Promise<void> {
        return new Promise((resolve, reject) => {
            const failed = (error: Error) => {
                this.dispose();
                reject(error);
            };
            this.server.once('error', failed);
            this.server.listen(port, '127.0.0.1', () => {
                this.server.off('error', failed);
                resolve();
            });
        });
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        clearInterval(this.heartbeat);
        clearTimeout(this.idleTimer);
        if (this.browser) this.closeBrowser(this.browser);
        for (const item of this.windows.values()) item.control.terminate();
        this.windows.clear();
        this.wss.close();
        this.server.close();
    }

    private scheduleIdle() {
        clearTimeout(this.idleTimer);
        if (!this.disposed && !this.windows.size)
            this.idleTimer = setTimeout(() => this.dispose(), this.idleMs);
    }

    private json(res: http.ServerResponse, status: number, body: unknown) {
        res.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'access-control-allow-origin': '*',
        });
        res.end(JSON.stringify(body));
    }

    private target(): WindowInfo | undefined {
        if (this.activeWindow) return this.windows.get(this.activeWindow);
        return this.windows.size === 1
            ? this.windows.values().next().value
            : undefined;
    }

    private async handleHttp(
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ) {
        if (!isLocalCompanionRequest(req)) {
            this.json(res, 403, { error: 'local_clients_only' });
            return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/cph-submit/pair' || url.pathname === '/cph-submit/pair/request') {
            req.resume();
            this.json(res, 410, { error: 'automatic_connection_required', message: '浏览器后端现在自动连接，请更新浏览器后端。' });
            return;
        }
        if (url.pathname === '/cph-window/health') {
            this.json(res, 200, { brokerVersion: BROKER_VERSION });
            return;
        }
        if (req.method === 'OPTIONS') {
            res.writeHead(204, {
                'access-control-allow-origin': '*',
                'access-control-allow-headers': 'content-type,x-cph-client',
                'access-control-allow-methods': 'POST,GET,OPTIONS',
            });
            res.end();
            return;
        }
        if (
            ![
                '/',
                '/cph-submit/health',
                '/cph-submit/pair/request',
                '/cph-submit/pair',
                '/getSubmit',
                '/cph-submit/poll',
            ].includes(url.pathname)
        ) {
            this.json(res, 404, { error: 'not_found' });
            return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const part of req) {
            size += part.length;
            if (size > MAX_PAYLOAD) {
                this.json(res, 413, { error: 'request_too_large' });
                return;
            }
            chunks.push(Buffer.from(part));
        }
        const body = Buffer.concat(chunks);
        let target = this.target();
        if (!target && url.pathname === '/cph-submit/health')
            target = this.windows.values().next().value;
        if (url.pathname === '/' && req.method === 'POST') {
            let data: { batch?: { id?: unknown; size?: unknown } };
            try {
                data = JSON.parse(body.toString('utf8'));
            } catch {
                this.json(res, 400, { error: 'invalid_json' });
                return;
            }
            const batchId = data?.batch?.id;
            if (
                typeof batchId === 'string' &&
                batchId.length <= 200 &&
                Number(data.batch?.size) > 1
            ) {
                const batch = this.batches.get(batchId);
                if (batch && batch.expires > Date.now()) {
                    target = this.windows.get(batch.windowId);
                    if (!target) {
                        this.json(res, 409, { error: 'batch_owner_closed' });
                        return;
                    }
                } else if (target) {
                    this.batches.set(batchId, {
                        windowId: target.id,
                        expires: Date.now() + 300_000,
                    });
                }
            }
        }
        if (!target) {
            this.json(res, this.windows.size ? 409 : 503, {
                error: this.windows.size
                    ? 'activate_target_vscode_window'
                    : 'no_vscode_windows',
                message:
                    '导入前请先激活接收题目的 VS Code 窗口。',
            });
            return;
        }
        await new Promise<void>((resolve, reject) => {
            const proxy = http.request(
                {
                    hostname: '127.0.0.1',
                    port: target.port,
                    path: req.url,
                    method: req.method,
                    headers: {
                        ...req.headers,
                        host: `127.0.0.1:${target.port}`,
                    },
                },
                (response) => {
                    res.writeHead(response.statusCode ?? 502, response.headers);
                    response.pipe(res);
                    response.on('end', resolve);
                    response.on('error', reject);
                },
            );
            proxy.setTimeout(120_000, () =>
                proxy.destroy(new Error('窗口请求超时')),
            );
            proxy.on('error', reject);
            proxy.end(body);
        });
    }

    private async upgrade(
        req: http.IncomingMessage,
        socket: Duplex,
        head: Buffer,
    ) {
        if (!isLocalCompanionRequest(req)) {
            socket.destroy();
            return;
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/cph-window/control') {
            if (
                !equal(req.headers.authorization ?? '', `Bearer ${this.secret}`)
            ) {
                socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
                socket.destroy();
                return;
            }
            this.wss.handleUpgrade(req, socket, head, (ws) => this.control(ws));
            return;
        }
        if (url.pathname !== '/cph-submit/ws' || req.headers.origin !== BROWSER_EXTENSION_ORIGIN) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            socket.destroy();
            return;
        }
        if (this.browser) {
            socket.write('HTTP/1.1 409 Conflict\r\n\r\n');
            socket.destroy();
            return;
        }
        if (this.peerCheckPending) {
            socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
            socket.destroy();
            return;
        }
        this.peerCheckPending = true;
        let sameUser = false;
        try {
            sameUser = await this.sameUserPeer(req.socket);
        } finally {
            this.peerCheckPending = false;
        }
        if (!sameUser || this.disposed || socket.destroyed) {
            if (!socket.destroyed) socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            socket.destroy();
            return;
        }
        if (this.browser) {
            socket.write('HTTP/1.1 409 Conflict\r\n\r\n');
            socket.destroy();
            return;
        }
        const token = browserBridgeToken(this.secret);
        const browser: Browser = {
            token,
            upstreams: new Map(),
            pending: [],
            pendingBytes: 0,
            closed: false,
        };
        this.browser = browser;
        await Promise.all(
            [...this.windows.values()].map((item) =>
                this.attach(browser, item),
            ),
        );
        if (browser.closed || !browser.upstreams.size || socket.destroyed) {
            this.closeBrowser(browser);
            if (!socket.destroyed) {
                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
                socket.destroy();
            }
            return;
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => {
            browser.socket = ws;
            ws.on('error', (error) =>
                console.error('exCPH browser socket:', error.message),
            );
            ws.on('close', () => this.closeBrowser(browser));
            ws.on('message', (data) => {
                try {
                    const message = JSON.parse(
                        data.toString(),
                    ) as ClientMessage;
                    if (message.protocolVersion !== PROTOCOL_VERSION)
                        throw new Error('Unsupported protocol');
                    this.fromBrowser(browser, message);
                } catch {
                    ws.close(1003, 'Invalid browser message');
                }
            });
            for (const message of browser.pending) write(ws, message);
            browser.pending = [];
            browser.pendingBytes = 0;
        });
    }

    private control(socket: WebSocket) {
        let item: WindowInfo | undefined;
        const registrationTimer = setTimeout(
            () => socket.close(1008, 'Registration required'),
            5000,
        );
        socket.on('error', (error) =>
            console.error('exCPH window socket:', error.message),
        );
        socket.on('pong', () => {
            if (item) item.alive = true;
        });
        socket.on('message', (raw) => {
            try {
                const message = JSON.parse(raw.toString()) as {
                    type: string;
                    id: string;
                    port: number;
                    title: string;
                    focused: boolean;
                };
                if (message.type === 'focus' && item) {
                    if (message.focused) this.activeWindow = item.id;
                    return;
                }
                if (
                    message.type !== 'register' ||
                    item ||
                    !/^[a-f0-9-]{36}$/.test(message.id) ||
                    !Number.isInteger(message.port) ||
                    message.port < 1 ||
                    message.port > 65535 ||
                    typeof message.title !== 'string' ||
                    message.title.length > 200 ||
                    this.windows.has(message.id) ||
                    this.windows.size >= 64
                ) {
                    throw new Error('Invalid window registration');
                }
                clearTimeout(registrationTimer);
                clearTimeout(this.idleTimer);
                item = {
                    id: message.id,
                    port: message.port,
                    title: message.title,
                    control: socket,
                    alive: true,
                    jobs: new Map(),
                };
                this.windows.set(item.id, item);
                if (message.focused) this.activeWindow = item.id;
                write(socket, {
                    type: 'registered',
                    brokerVersion: BROKER_VERSION,
                });
                if (this.browser) void this.attach(this.browser, item);
            } catch {
                socket.close(1003, 'Invalid window control message');
            }
        });
        socket.on('close', () => {
            clearTimeout(registrationTimer);
            if (!item) return;
            this.windows.delete(item.id);
            if (this.activeWindow === item.id) this.activeWindow = undefined;
            this.stopWindowJobs(item);
            const upstream = this.browser?.upstreams.get(item.id);
            this.browser?.upstreams.delete(item.id);
            upstream?.close();
            if (!this.windows.size && this.browser)
                this.closeBrowser(this.browser);
            this.scheduleIdle();
        });
    }

    private attach(
        browser: Browser,
        item: WindowInfo,
        attempt = 0,
    ): Promise<void> {
        if (browser.closed || browser.upstreams.has(item.id))
            return Promise.resolve();
        return new Promise((resolve, reject) => {
            const upstream = new WebSocket(
                `ws://127.0.0.1:${
                    item.port
                }/cph-submit/ws?token=${encodeURIComponent(browser.token)}`,
                { maxPayload: MAX_PAYLOAD, handshakeTimeout: 5000 },
            );
            let accepted = false;
            const timer = setTimeout(() => {
                console.error('exCPH window did not complete its handshake');
                upstream.terminate();
                resolve();
            }, 5000);
            const finish = () => {
                clearTimeout(timer);
                resolve();
            };
            upstream.on('open', () => {
                if (browser.closed || this.windows.get(item.id) !== item)
                    upstream.close();
            });
            upstream.on('error', (error) => {
                console.error('exCPH window connection:', error.message);
                finish();
            });
            upstream.on('close', (code) => {
                clearTimeout(timer);
                if (
                    !accepted &&
                    code === 1013 &&
                    attempt < 10 &&
                    !browser.closed &&
                    this.windows.get(item.id) === item
                ) {
                    setTimeout(
                        () =>
                            void this.attach(browser, item, attempt + 1).then(
                                resolve,
                                reject,
                            ),
                        200,
                    );
                    return;
                }
                finish();
                if (browser.upstreams.get(item.id) !== upstream) return;
                browser.upstreams.delete(item.id);
                if (!browser.closed) {
                    this.stopWindowJobs(item);
                    if (code === 4001) this.closeBrowser(browser, 4001);
                    else if (this.windows.has(item.id))
                        item.control.close(1012, 'Reconnect window transport');
                }
            });
            upstream.on('message', (raw) => {
                if (browser.closed) return;
                try {
                    const message = JSON.parse(raw.toString()) as ServerMessage;
                    if (!accepted) {
                        if (
                            message.type !== 'hello' ||
                            message.protocolVersion !== PROTOCOL_VERSION ||
                            message.connected !== true ||
                            this.windows.get(item.id) !== item
                        )
                            throw new Error('Window handshake required');
                        accepted = true;
                        browser.upstreams.set(item.id, upstream);
                        finish();
                    }
                    this.fromWindow(browser, item, message);
                } catch {
                    upstream.close(1003, 'Invalid window message');
                }
            });
        });
    }

    private toBrowser(browser: Browser, message: ServerMessage) {
        if (browser.closed) return;
        if (browser.socket) write(browser.socket, message);
        else {
            const bytes = Buffer.byteLength(JSON.stringify(message), 'utf8');
            if (
                browser.pending.length >= 256 ||
                browser.pendingBytes + bytes > MAX_PAYLOAD
            ) {
                this.closeBrowser(browser);
                return;
            }
            browser.pendingBytes += bytes;
            browser.pending.push(message);
        }
    }

    private fromWindow(
        browser: Browser,
        item: WindowInfo,
        message: ServerMessage,
    ) {
        if (message.protocolVersion !== PROTOCOL_VERSION)
            throw new Error('Unsupported protocol');
        if (message.type === 'submit_request') {
            item.jobs.set(
                message.request.jobId,
                item.jobs.get(message.request.jobId) ?? {
                    expiresAt: Date.now() + 31 * 60_000,
                },
            );
            this.toBrowser(browser, {
                ...message,
                request: {
                    ...message.request,
                    jobId: encode(item.id, message.request.jobId),
                },
            });
        } else if (
            message.type === 'parse_request' ||
            message.type === 'codeforces_contest_request' ||
            message.type === 'contest_request'
        ) {
            this.parseOwner = item.id;
            this.toBrowser(browser, {
                ...message,
                requestId: encode(item.id, message.requestId),
            });
        } else if ('jobId' in message) {
            if (message.type === 'cancel' || message.type === 'stop_tracking')
                item.jobs.delete(message.jobId);
            this.toBrowser(browser, {
                ...message,
                jobId: encode(item.id, message.jobId),
            });
        } else this.toBrowser(browser, message);
    }

    private orphan(browser: Browser, id: string, submissionId?: string) {
        this.toBrowser(
            browser,
            submissionId
                ? {
                      type: 'stop_tracking',
                      protocolVersion: PROTOCOL_VERSION,
                      jobId: id,
                      submissionId,
                  }
                : {
                      type: 'cancel',
                      protocolVersion: PROTOCOL_VERSION,
                      jobId: id,
                  },
        );
    }

    private fromBrowser(browser: Browser, message: ClientMessage) {
        if (message.type === 'hello') {
            for (const [owner, upstream] of browser.upstreams) {
                const lastSequences: Record<string, number> = {};
                for (const [id, sequence] of Object.entries(
                    message.lastSequences,
                )) {
                    const route = decode(id);
                    if (route?.owner === owner)
                        lastSequences[route.id] = sequence;
                }
                write(upstream, { ...message, lastSequences });
            }
        } else if (message.type === 'pong') {
            for (const upstream of browser.upstreams.values())
                write(upstream, message);
        } else if (message.type === 'resume') {
            for (const job of message.jobs) {
                const route = decode(job.request.jobId);
                const upstream = route && browser.upstreams.get(route.owner);
                if (!route || !upstream) {
                    this.orphan(
                        browser,
                        job.request.jobId,
                        job.events.find((event) => event.submissionId)
                            ?.submissionId,
                    );
                    continue;
                }
                if (
                    job.events.some(
                        (event) => event.jobId !== job.request.jobId,
                    )
                )
                    throw new Error('Mismatched replay identity');
                write(upstream, {
                    ...message,
                    jobs: [
                        {
                            request: { ...job.request, jobId: route.id },
                            events: job.events.map((event) => ({
                                ...event,
                                jobId: route.id,
                            })),
                        },
                    ],
                });
                const receipt = job.events.find((event) => event.submissionId)
                    ?.submissionId;
                this.windows.get(route.owner)?.jobs.set(route.id, {
                    submissionId: receipt,
                    expiresAt: Date.now() + 31 * 60_000,
                });
            }
        } else if (message.type === 'diagnostic') {
            for (const [owner, upstream] of browser.upstreams) {
                write(upstream, {
                    ...message,
                    diagnostic: {
                        ...message.diagnostic,
                        parse:
                            this.parseOwner === owner
                                ? message.diagnostic.parse
                                : undefined,
                        jobs: message.diagnostic.jobs.flatMap((job) => {
                            const route = decode(job.jobId);
                            return route?.owner === owner
                                ? [{ ...job, jobId: route.id }]
                                : [];
                        }),
                    },
                });
            }
        } else if (
            message.type === 'parse_result' ||
            message.type === 'codeforces_contest_result' ||
            message.type === 'contest_result'
        ) {
            const route = decode(message.requestId);
            if (route)
                write(browser.upstreams.get(route.owner), {
                    ...message,
                    requestId: route.id,
                });
        } else {
            const id =
                message.type === 'event' ? message.event.jobId : message.jobId;
            const route = decode(id);
            const upstream = route && browser.upstreams.get(route.owner);
            if (!route || !upstream) {
                if (message.type === 'event')
                    this.orphan(browser, id, message.event.submissionId);
                return;
            }
            if (message.type === 'event') {
                const item = this.windows.get(route.owner);
                if (message.event.submissionId)
                    item?.jobs.set(route.id, {
                        submissionId: message.event.submissionId,
                        expiresAt:
                            item.jobs.get(route.id)?.expiresAt ??
                            Date.now() + 31 * 60_000,
                    });
                write(upstream, {
                    ...message,
                    event: { ...message.event, jobId: route.id },
                });
            } else write(upstream, { ...message, jobId: route.id });
        }
    }

    private stopWindowJobs(item: WindowInfo) {
        if (this.browser)
            for (const [id, job] of item.jobs)
                this.orphan(
                    this.browser,
                    encode(item.id, id),
                    job.submissionId,
                );
        item.jobs.clear();
    }

    private closeBrowser(browser: Browser, code = 1001) {
        if (browser.closed) return;
        browser.closed = true;
        browser.token = '';
        browser.pending = [];
        browser.pendingBytes = 0;
        browser.socket?.close(
            code,
            code === 4001 ? 'Pairing changed' : 'Broker connection ended',
        );
        for (const upstream of browser.upstreams.values()) upstream.close();
        browser.upstreams.clear();
        for (const item of this.windows.values()) item.jobs.clear();
        if (this.browser === browser) this.browser = undefined;
    }
}
