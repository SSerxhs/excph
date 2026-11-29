import crypto from 'crypto';
import { EventEmitter } from 'events';
import http from 'http';
import {
    PROTOCOL_VERSION,
    isTerminalState,
    isSubmissionEvent,
    type BrowserDiagnostic,
    type ClientMessage,
    type ServerMessage,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import { WebSocket, WebSocketServer } from 'ws';

export type ProtocolServerOptions = {
    port?: number;
    pairingAllowed?: boolean;
    heartbeatMs?: number;
};

export class LiveProtocolServer {
    private readonly events = new EventEmitter();
    private readonly httpServer: http.Server;
    private readonly websocketServer = new WebSocketServer({ noServer: true });
    private socket?: WebSocket;
    private pinnedToken?: string;
    private readonly resumed = new Map<
        string,
        { request: SubmissionRequest; events: SubmissionEvent[] }
    >();
    private readonly port: number;
    private readonly pairingAllowed: boolean;
    private readonly heartbeatMs: number;
    private heartbeat?: NodeJS.Timeout;
    private latestDiagnostic?: BrowserDiagnostic;

    public constructor(options: ProtocolServerOptions = {}) {
        this.port = options.port ?? 27121;
        this.pairingAllowed = options.pairingAllowed ?? false;
        this.heartbeatMs = options.heartbeatMs ?? 20_000;
        this.httpServer = http.createServer(this.handleHttp);
        this.httpServer.on('upgrade', this.handleUpgrade);
        this.websocketServer.on('connection', this.handleConnection);
    }

    public async start(): Promise<void> {
        await new Promise<void>((resolve, reject) => {
            const onError = (error: NodeJS.ErrnoException): void => {
                this.httpServer.off('listening', onListening);
                if (error.code === 'EADDRINUSE') {
                    reject(
                        new Error(
                            `Port ${this.port} is already in use. Close the VS Code window that owns the exCPH companion service before running live submissions.`,
                        ),
                    );
                    return;
                }
                reject(error);
            };
            const onListening = (): void => {
                this.httpServer.off('error', onError);
                resolve();
            };
            this.httpServer.once('error', onError);
            this.httpServer.once('listening', onListening);
            this.httpServer.listen(this.port, '127.0.0.1');
        });
        this.heartbeat = setInterval(() => {
            if (this.socket?.readyState !== WebSocket.OPEN) return;
            this.socket.send(
                JSON.stringify({
                    type: 'ping',
                    protocolVersion: PROTOCOL_VERSION,
                    sentAt: new Date().toISOString(),
                } satisfies ServerMessage),
            );
        }, this.heartbeatMs);
    }

    public async stop(): Promise<void> {
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.heartbeat = undefined;
        this.socket?.close(1001, 'Live submission test completed');
        this.websocketServer.close();
        if (!this.httpServer.listening) return;
        await new Promise<void>((resolve) => this.httpServer.close(() => resolve()));
    }

    public async waitForBrowser(
        timeoutMs: number,
        signal?: AbortSignal,
    ): Promise<void> {
        if (this.socket?.readyState === WebSocket.OPEN) return;
        await this.waitFor('connected', timeoutMs, signal);
    }

    public async waitForCompatibleBrowser(
        requiredVersion: string,
        timeoutMs: number,
        signal?: AbortSignal,
    ): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        await this.waitForBrowser(timeoutMs, signal);
        if (!this.latestDiagnostic) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                throw new Error(
                    'Timed out waiting for the browser backend diagnostic.',
                );
            }
            await this.waitFor('diagnostic', remaining, signal);
        }
        const actualVersion = this.latestDiagnostic?.browserVersion;
        if (actualVersion !== requiredVersion) {
            throw new Error(
                `Browser backend ${actualVersion ?? 'unknown'} is connected, but ${requiredVersion} is required. Reload the unpacked extension before starting live submissions. No submission was started.`,
            );
        }
    }

    public listeningPort(): number {
        const address = this.httpServer.address();
        if (!address || typeof address === 'string')
            throw new Error('Live protocol server is not listening.');
        return address.port;
    }

    public sendSubmission(request: SubmissionRequest): void {
        this.send({
            type: 'submit_request',
            protocolVersion: PROTOCOL_VERSION,
            request,
        });
    }

    public pendingResumedJobs(): SubmissionRequest[] {
        return [...this.resumed.values()]
            .filter((job) => {
                const last = job.events[job.events.length - 1];
                return !last || !isTerminalState(last.state);
            })
            .map((job) => job.request);
    }

    public pendingResumedJobDetails(): Array<{
        request: SubmissionRequest;
        lastEvent?: SubmissionEvent;
    }> {
        return [...this.resumed.values()]
            .map((job) => ({
                request: job.request,
                lastEvent: job.events[job.events.length - 1],
            }))
            .filter(
                (job) =>
                    !job.lastEvent ||
                    !isTerminalState(job.lastEvent.state),
            );
    }

    public async waitForResumedJobs(
        timeoutMs: number,
        signal?: AbortSignal,
    ): Promise<void> {
        if (this.pendingResumedJobs().length === 0) return;
        await this.waitFor('resumed-jobs-finished', timeoutMs, signal);
    }

    public clearPendingResumedJobs(): void {
        for (const job of this.pendingResumedJobDetails()) {
            const submissionId = job.lastEvent?.submissionId;
            if (submissionId) {
                this.stopTracking(job.request.jobId, submissionId);
            } else {
                this.cancel(job.request.jobId);
            }
        }
        this.resumed.clear();
        this.events.emit('resumed-jobs-finished');
    }

    public cancel(jobId: string): void {
        this.send({ type: 'cancel', protocolVersion: PROTOCOL_VERSION, jobId });
    }

    public stopTracking(jobId: string, submissionId: string): void {
        this.send({
            type: 'stop_tracking',
            protocolVersion: PROTOCOL_VERSION,
            jobId,
            submissionId,
        });
    }

    public onAck(listener: (jobId: string) => void): () => void {
        this.events.on('ack', listener);
        return () => this.events.off('ack', listener);
    }

    public onSubmissionEvent(
        listener: (event: SubmissionEvent) => void,
    ): () => void {
        this.events.on('submission-event', listener);
        return () => this.events.off('submission-event', listener);
    }

    public onDiagnostic(
        listener: (diagnostic: BrowserDiagnostic) => void,
    ): () => void {
        this.events.on('diagnostic', listener);
        return () => this.events.off('diagnostic', listener);
    }

    private waitFor(
        name: string,
        timeoutMs: number,
        signal?: AbortSignal,
    ): Promise<void> {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.events.off(name, done);
                signal?.removeEventListener('abort', aborted);
                reject(
                    new Error(
                        `Timed out after ${timeoutMs}ms waiting for browser ${name}.`,
                    ),
                );
            }, timeoutMs);
            const done = (): void => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', aborted);
                resolve();
            };
            const aborted = (): void => {
                clearTimeout(timer);
                this.events.off(name, done);
                reject(new Error('Waiting for browser was cancelled.'));
            };
            this.events.once(name, done);
            if (signal?.aborted) aborted();
            else signal?.addEventListener('abort', aborted, { once: true });
        });
    }

    private readonly handleHttp = (
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ): void => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (
            url.pathname === '/cph-submit/health' &&
            req.method === 'GET'
        ) {
            this.json(res, 200, {
                protocolVersion: PROTOCOL_VERSION,
                paired: Boolean(this.pinnedToken),
                connected: this.socket?.readyState === WebSocket.OPEN,
                liveTest: true,
            });
            return;
        }
        if (
            url.pathname === '/cph-submit/pair/request' &&
            req.method === 'POST'
        ) {
            if (
                !this.pairingAllowed ||
                req.headers['x-cph-client'] !== 'browser-backend'
            ) {
                this.json(res, 403, {
                    error: this.pairingAllowed
                        ? 'invalid_pairing_client'
                        : 'pairing_not_enabled',
                });
                return;
            }
            this.pinnedToken = crypto.randomBytes(32).toString('base64url');
            this.json(res, 200, {
                protocolVersion: PROTOCOL_VERSION,
                token: this.pinnedToken,
            });
            return;
        }
        this.json(res, 404, { error: 'not_found' });
    };

    private readonly handleUpgrade = (
        req: http.IncomingMessage,
        socket: import('stream').Duplex,
        head: Buffer,
    ): void => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const automatic = this.pairingAllowed && req.headers.origin === 'chrome-extension://fpholjkfoceemmplfgmofgbokdlnkaog';
        const token = url.searchParams.get('token') ?? (automatic ? 'automatic-browser' : '');
        if (url.pathname !== '/cph-submit/ws' || !token) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }
        if (this.pinnedToken && this.pinnedToken !== token) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }
        this.pinnedToken = token;
        this.websocketServer.handleUpgrade(req, socket, head, (ws) => {
            this.websocketServer.emit('connection', ws, req);
        });
    };

    private readonly handleConnection = (socket: WebSocket): void => {
        if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            socket.close(1013, 'A browser backend is already connected');
            return;
        }
        this.latestDiagnostic = undefined;
        this.socket = socket;
        socket.on('message', (raw) => this.handleMessage(raw.toString()));
        socket.on('close', () => {
            if (this.socket === socket) {
                this.socket = undefined;
                this.latestDiagnostic = undefined;
            }
            this.events.emit('disconnected');
        });
        this.send({
            type: 'hello',
            protocolVersion: PROTOCOL_VERSION,
            connected: true,
        });
        this.events.emit('connected');
    };

    private handleMessage(raw: string): void {
        let message: ClientMessage;
        try {
            message = JSON.parse(raw) as ClientMessage;
        } catch {
            this.socket?.close(1003, 'Invalid JSON');
            return;
        }
        if (message.protocolVersion !== PROTOCOL_VERSION) {
            this.socket?.close(1002, 'Unsupported protocol');
            return;
        }
        if (message.type === 'hello') {
            this.send({
                type: 'hello',
                protocolVersion: PROTOCOL_VERSION,
                connected: true,
            });
            return;
        }
        if (message.type === 'resume') {
            for (const job of message.jobs) {
                this.resumed.set(job.request.jobId, {
                    request: job.request,
                    events: [...job.events],
                });
                for (const event of job.events) {
                    this.acceptEvent(event);
                }
            }
            if (this.pendingResumedJobs().length === 0)
                this.events.emit('resumed-jobs-finished');
            return;
        }
        if (message.type === 'ack') {
            this.events.emit('ack', message.jobId);
            return;
        }
        if (message.type === 'event' && isSubmissionEvent(message.event)) {
            this.acceptEvent(message.event);
            return;
        }
        if (message.type === 'diagnostic') {
            this.latestDiagnostic = message.diagnostic;
            this.events.emit('diagnostic', message.diagnostic);
            return;
        }
    }

    private acceptEvent(event: SubmissionEvent): void {
        const resumed = this.resumed.get(event.jobId);
        if (resumed) {
            const previous = resumed.events[resumed.events.length - 1];
            if (!previous || event.sequence > previous.sequence)
                resumed.events.push(event);
            if (isTerminalState(event.state)) this.resumed.delete(event.jobId);
            if (this.resumed.size === 0)
                this.events.emit('resumed-jobs-finished');
        }
        this.send({
            type: 'event_ack',
            protocolVersion: PROTOCOL_VERSION,
            jobId: event.jobId,
            sequence: event.sequence,
        });
        this.events.emit('submission-event', event);
    }

    private send(message: ServerMessage): void {
        if (this.socket?.readyState !== WebSocket.OPEN) {
            if (message.type === 'hello') return;
            throw new Error('The exCPH browser backend is not connected.');
        }
        this.socket.send(JSON.stringify(message));
    }

    private json(
        res: http.ServerResponse,
        status: number,
        body: unknown,
    ): void {
        const content = JSON.stringify(body);
        res.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(content),
            'cache-control': 'no-store',
        });
        res.end(content);
    }
}
