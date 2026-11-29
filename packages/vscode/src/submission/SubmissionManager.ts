import crypto from 'crypto';
import http from 'http';
import type { FSWatcher } from 'fs';
import * as vscode from 'vscode';
import { WebSocket, WebSocketServer } from 'ws';
import {
    ClientMessage,
    BrowserDiagnostic,
    PROTOCOL_VERSION,
    ServerMessage,
    SubmissionEvent,
    SubmissionHistoryItem,
    SubmissionRequest,
    type ParsedTask,
    type ContestReference,
    canTransition,
    isParsedTask,
    isSubmissionEvent,
    isWithinSubmissionDebounce,
    isFreshSubmissionRequest,
    isTerminalState,
} from '@cph/protocol';
import { getJudgeViewProvider } from '../extension';
import { ParseRequestBroker } from './ParseRequestBroker';
import { ContestRequestBroker } from './ContestRequestBroker';
import { UserServiceState } from '../windows/UserServiceState';
import { browserBridgeToken } from '../windows/BrowserIdentity';

const HISTORY_KEY = 'cph.multiOj.submissionHistory';
const DELETED_HISTORY_KEY = 'cph.multiOj.deletedSubmissionHistory';
const QOJ_RESOURCE_MIGRATION_KEY = 'cph.multiOj.qojResourceColumnsV2';
const JOB_TTL_MS = 30 * 60 * 1000;

type StoredJob = {
    request: SubmissionRequest;
    state: SubmissionEvent;
    acknowledged: boolean;
    expiresAt: number;
};

export class SubmissionManager implements vscode.Disposable {
    private readonly jobs = new Map<string, StoredJob>();
    private readonly sockets = new Set<WebSocket>();
    private readonly socketTokenHashes = new Map<WebSocket, string>();
    private readonly cleanupTimers = new Set<NodeJS.Timeout>();
    private readonly authorizationWatcher: FSWatcher;
    private authorizationWatchFailed = false;
    private authorizationErrorReported = false;
    private disposed = false;
    private readonly lastBrowserMessageAt = new Map<WebSocket, number>();
    private readonly websocketServer = new WebSocketServer({ noServer: true });
    private browserDiagnostic?: BrowserDiagnostic;
    private lastEnqueuedAt = 0;
    private readonly parseBroker = new ParseRequestBroker((message) =>
        this.broadcast(message),
    );
    private readonly contestBroker = new ContestRequestBroker((message) =>
        this.broadcast(message),
    );
    private heartbeat?: NodeJS.Timeout;
    private readonly historyMigration: Thenable<void>;
    private readonly statusBar = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Left,
        10,
    );

    public constructor(
        private readonly context: Pick<
            vscode.ExtensionContext,
            'workspaceState'
        >,
        private readonly server: http.Server,
        private readonly userService: UserServiceState,
    ) {
        this.authorizationWatcher = userService.watchBrowserToken(
            () => this.refreshAuthorization(),
            (error) => {
                this.authorizationWatchFailed = true;
                this.reportAuthorizationError(error);
            },
        );
        this.server.on('upgrade', this.handleUpgrade);
        this.websocketServer.on('connection', this.handleConnection);
        this.heartbeat = setInterval(() => this.ping(), 20_000);
        this.statusBar.command = 'cph.openSubmission';
        this.statusBar.text = '$(debug-disconnect) exCPH：浏览器未连接';
        this.statusBar.tooltip =
            '连接 exCPH 浏览器后端后即可向在线评测平台提交';
        this.statusBar.show();
        this.historyMigration = this.migrateLegacyQojResources();
        this.refreshAuthorization();
    }

    public async isAuthorized(token: string): Promise<boolean> {
        this.assertAuthorizationAvailable();
        const secret = await this.userService.registrationSecret();
        this.assertAuthorizationAvailable();
        if (!safeEqual(browserBridgeToken(secret), token)) return false;
        this.userService.setBrowserTokenHash(sha256(token));
        return true;
    }

    public enqueue(
        request: SubmissionRequest,
        commandAt = Date.now(),
    ): boolean {
        if (isWithinSubmissionDebounce(this.lastEnqueuedAt, commandAt)) {
            return false;
        }
        this.lastEnqueuedAt = commandAt;
        const event: SubmissionEvent = {
            protocolVersion: PROTOCOL_VERSION,
            jobId: request.jobId,
            sequence: 0,
            state: 'queued',
            timestamp: new Date().toISOString(),
        };
        this.jobs.set(request.jobId, {
            request,
            state: event,
            acknowledged: false,
            expiresAt: Date.now() + JOB_TTL_MS,
        });
        this.publishEvent(event);
        this.dispatchPending();
        return true;
    }

    public cancel(jobId?: string): boolean {
        const job = jobId ? this.jobs.get(jobId) : this.latestActiveJob();
        if (!job || isTerminalState(job.state.state)) {
            return false;
        }
        if (job.state.submissionId) {
            this.broadcast({
                type: 'stop_tracking',
                protocolVersion: PROTOCOL_VERSION,
                jobId: job.request.jobId,
                submissionId: job.state.submissionId,
            });
            const event: SubmissionEvent = {
                ...this.nextEvent(job, 'cancelled'),
                submissionId: job.state.submissionId,
                detailUrl: job.state.detailUrl,
                verdict:
                    '已停止跟踪；OJ 上的提交记录未被撤回。',
            };
            job.state = event;
            this.persistHistory(job);
            this.publishEvent(event);
            this.finalize(job);
            return true;
        }
        const event = this.nextEvent(job, 'cancelled');
        job.state = event;
        this.broadcast({
            type: 'cancel',
            protocolVersion: PROTOCOL_VERSION,
            jobId: job.request.jobId,
        });
        const history = this.persistHistory(job);
        this.publishEvent(event, history);
        this.finalize(job);
        return true;
    }

    public latestSubmission(): SubmissionHistoryItem | undefined {
        const history = this.history();
        return history[0];
    }

    public history(): SubmissionHistoryItem[] {
        const stored = this.context.workspaceState.get<
            Array<SubmissionHistoryItem & Record<string, unknown>>
        >(HISTORY_KEY, []);
        const deleted = this.deletedHistoryJobIds();
        return stored
            .filter((item) => !deleted.has(item.jobId))
            .slice(0, 20)
            .map(sanitizeHistoryItem);
    }

    public async deleteHistory(jobId: string): Promise<void> {
        const stored = this.context.workspaceState.get<
            Array<SubmissionHistoryItem & Record<string, unknown>>
        >(HISTORY_KEY, []);
        const deleted = [
            jobId,
            ...this.context.workspaceState
                .get<string[]>(DELETED_HISTORY_KEY, [])
                .filter((id) => id !== jobId),
        ].slice(0, 100);
        await Promise.all([
            this.context.workspaceState.update(
                HISTORY_KEY,
                stored.filter((item) => item.jobId !== jobId),
            ),
            this.context.workspaceState.update(DELETED_HISTORY_KEY, deleted),
        ]);
        await this.publishSnapshot();
    }

    public async diagnosticSnapshot(): Promise<Record<string, unknown>> {
        const address = this.server.address();
        return {
            ownsCompanionPort: this.ownsCompanionPort(),
            serviceMode: 'multi-window',
            authorizationScope: 'os-user',
            windowPort:
                typeof address === 'object' && address
                    ? address.port
                    : undefined,
            paired: await this.hasPairedBrowser(),
            connected: this.hasConnectedBrowser(),
            activeJobs: [...this.jobs.values()].map((job) => ({
                jobId: job.request.jobId,
                oj: job.request.oj,
                problemId: job.request.problem.id,
                language: job.request.language,
                createdAt: job.request.createdAt,
                state: job.state,
                acknowledged: job.acknowledged,
                expiresAt: new Date(job.expiresAt).toISOString(),
            })),
            history: this.history(),
            browser: this.browserDiagnostic,
        };
    }

    private async migrateLegacyQojResources(): Promise<void> {
        if (
            this.context.workspaceState.get<boolean>(
                QOJ_RESOURCE_MIGRATION_KEY,
                false,
            )
        ) {
            return;
        }
        const stored = this.context.workspaceState.get<
            Array<SubmissionHistoryItem & Record<string, unknown>>
        >(HISTORY_KEY, []);
        const migrated = stored.map((item) => {
            if (item.oj !== 'qoj') return item;
            const copy = { ...item };
            delete copy.timeMs;
            delete copy.memoryBytes;
            return copy;
        });
        await this.context.workspaceState.update(HISTORY_KEY, migrated);
        await this.context.workspaceState.update(
            QOJ_RESOURCE_MIGRATION_KEY,
            true,
        );
    }

    public hasConnectedBrowser(): boolean {
        return this.sockets.size > 0;
    }

    public async hasPairedBrowser(): Promise<boolean> {
        this.assertAuthorizationAvailable();
        return Boolean(this.userService.browserTokenHash());
    }

    public ownsCompanionPort(): boolean {
        return this.server.listening;
    }

    public requestParse(): Promise<ParsedTask> {
        if (!this.hasConnectedBrowser()) {
            return Promise.reject(
                new Error('浏览器后端未连接，请启动或更新浏览器后端。'),
            );
        }
        return this.parseBroker.request();
    }

    public requestContest(contest: ContestReference): Promise<ParsedTask[]> {
        if (!this.hasConnectedBrowser()) {
            return Promise.reject(
                new Error('浏览器后端未连接，请启动或更新浏览器后端。'),
            );
        }
        return this.contestBroker.request(contest);
    }

    public handleHttp = async (
        req: http.IncomingMessage,
        res: http.ServerResponse,
    ): Promise<boolean> => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (
            url.pathname === '/getSubmit' ||
            url.pathname === '/cph-submit/poll'
        ) {
            json(res, 426, {
                error: 'upgrade_required',
                message: '请安装并连接 exCPH 浏览器后端。',
            });
            return true;
        }
        if (url.pathname === '/cph-submit/health' && req.method === 'GET') {
            json(res, 200, {
                protocolVersion: PROTOCOL_VERSION,
                authorizationScope: 'os-user',
                paired: await this.hasPairedBrowser(),
                connected: this.hasConnectedBrowser(),
            });
            return true;
        }
        if (url.pathname === '/cph-submit/pair' || url.pathname === '/cph-submit/pair/request') {
            req.resume();
            json(res, 410, {
                error: 'automatic_connection_required',
                message: '浏览器后端现在自动连接，请更新浏览器后端。',
            });
            return true;
        }
        return false;
    };

    public dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.authorizationWatcher.close();
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.server.off('upgrade', this.handleUpgrade);
        this.closeSockets(1001, 'VS Code 扩展已停止');
        for (const timer of this.cleanupTimers) clearTimeout(timer);
        this.cleanupTimers.clear();
        this.jobs.clear();
        this.websocketServer.close();
        this.statusBar.dispose();
        this.parseBroker.dispose();
        this.contestBroker.dispose();
        if (this.server.listening) this.server.close();
    }

    private handleUpgrade = async (
        req: http.IncomingMessage,
        socket: import('stream').Duplex,
        head: Buffer,
    ) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname !== '/cph-submit/ws') {
            socket.destroy();
            return;
        }
        const token = url.searchParams.get('token') ?? '';
        let authorized: boolean;
        try {
            authorized = await this.isAuthorized(token);
        } catch (error) {
            this.reportAuthorizationError(error);
            socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
            socket.destroy();
            return;
        }
        if (!authorized) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
        }
        if (this.disposed || socket.destroyed) {
            socket.destroy();
            return;
        }
        this.websocketServer.handleUpgrade(req, socket, head, (ws) => {
            this.socketTokenHashes.set(ws, sha256(token));
            this.websocketServer.emit('connection', ws, req);
        });
    };

    private handleConnection = (socket: WebSocket) => {
        if (this.sockets.size > 0) {
            this.socketTokenHashes.delete(socket);
            socket.close(1013, 'A browser backend is already connected');
            return;
        }
        this.sockets.add(socket);
        this.lastBrowserMessageAt.set(socket, Date.now());
        socket.on('message', (raw) =>
            this.handleMessage(socket, raw.toString()),
        );
        socket.on('close', () => {
            this.sockets.delete(socket);
            this.socketTokenHashes.delete(socket);
            this.lastBrowserMessageAt.delete(socket);
            if (this.sockets.size === 0) {
                this.cancelUnsubmittedJobs(
                    '浏览器连接已断开；未取得提交编号的任务已取消，不会在重连后自动提交。',
                );
            }
            this.publishConnectionStatus();
        });
        socket.on('error', (error) => globalThis.logger.warn(error));
        this.refreshAuthorization();
        if (!this.sockets.has(socket)) return;
        this.send(socket, {
            type: 'hello',
            protocolVersion: PROTOCOL_VERSION,
            connected: true,
        });
        this.publishConnectionStatus();
        this.dispatchPending(socket);
    };

    private handleMessage(socket: WebSocket, raw: string): void {
        let message: ClientMessage;
        try {
            message = JSON.parse(raw) as ClientMessage;
        } catch {
            socket.close(1003, 'Invalid JSON');
            return;
        }
        if (message.protocolVersion !== PROTOCOL_VERSION) {
            socket.close(1002, 'Unsupported protocol');
            return;
        }
        this.lastBrowserMessageAt.set(socket, Date.now());
        if (message.type === 'commit_check') {
            const job = this.jobs.get(message.jobId);
            this.send(socket, {
                type: 'commit_check_result',
                protocolVersion: PROTOCOL_VERSION,
                jobId: message.jobId,
                nonce: message.nonce,
                ok: Boolean(
                    job &&
                        (job.state.state === 'queued' ||
                            job.state.state === 'dispatched') &&
                        !job.state.submissionId &&
                        isFreshSubmissionRequest(job.request.createdAt),
                ),
            });
            return;
        }
        if (message.type === 'hello') {
            this.dispatchPending(socket);
            return;
        }
        if (message.type === 'diagnostic') {
            this.browserDiagnostic = message.diagnostic;
            return;
        }
        if (message.type === 'resume') {
            for (const resumed of message.jobs) {
                const job = this.jobs.get(resumed.request.jobId);
                if (!job || isTerminalState(job.state.state)) {
                    const last = resumed.events
                        .slice()
                        .sort(
                            (left, right) => right.sequence - left.sequence,
                        )[0];
                    if (last?.submissionId) {
                        this.send(socket, {
                            type: 'stop_tracking',
                            protocolVersion: PROTOCOL_VERSION,
                            jobId: resumed.request.jobId,
                            submissionId: last.submissionId,
                        });
                    } else {
                        this.send(socket, {
                            type: 'cancel',
                            protocolVersion: PROTOCOL_VERSION,
                            jobId: resumed.request.jobId,
                        });
                    }
                    continue;
                }
                const replay = [...resumed.events].sort(
                    (left, right) => left.sequence - right.sequence,
                );
                // Tolerate browser backends affected by the old tab-id write
                // race, which could replay sequence 2+ without sequence 1.
                if (
                    job.state.state === 'queued' &&
                    replay[0] &&
                    replay[0].state !== 'dispatched' &&
                    replay[0].sequence > 1
                ) {
                    this.acceptEvent(socket, {
                        protocolVersion: PROTOCOL_VERSION,
                        jobId: resumed.request.jobId,
                        sequence: replay[0].sequence - 1,
                        state: 'dispatched',
                        timestamp: resumed.request.createdAt,
                    });
                }
                for (const event of replay) {
                    this.acceptEvent(socket, event);
                }
            }
            return;
        }
        if (message.type === 'ack') {
            const job = this.jobs.get(message.jobId);
            if (job) job.acknowledged = true;
            return;
        }
        if (message.type === 'stop_tracking') {
            const job = this.jobs.get(message.jobId);
            if (job?.state.submissionId) this.cancel(message.jobId);
            return;
        }
        if (message.type === 'parse_result') {
            if (!message.ok) {
                this.parseBroker.accept(
                    message.requestId,
                    false,
                    undefined,
                    message.error,
                );
            } else if (!isParsedTask(message.task)) {
                this.parseBroker.accept(
                    message.requestId,
                    false,
                    undefined,
                    '浏览器返回的题目数据无效。',
                );
            } else {
                this.parseBroker.accept(
                    message.requestId,
                    true,
                    message.task,
                    undefined,
                );
            }
            return;
        }
        if (
            message.type === 'codeforces_contest_result' ||
            message.type === 'contest_result'
        ) {
            const tasks = message.tasks;
            if (
                message.ok &&
                (!Array.isArray(tasks) ||
                    tasks.length === 0 ||
                    tasks.some((task) => !isParsedTask(task)))
            ) {
                this.contestBroker.accept(
                    message.requestId,
                    false,
                    undefined,
                    '浏览器返回的比赛数据无效。',
                );
            } else {
                this.contestBroker.accept(
                    message.requestId,
                    message.ok,
                    tasks,
                    message.error,
                );
            }
            return;
        }
        if (message.type === 'event' && isSubmissionEvent(message.event)) {
            this.acceptEvent(socket, message.event);
        }
    }

    private acceptEvent(socket: WebSocket, event: SubmissionEvent): void {
        const job = this.jobs.get(event.jobId);
        if (!job) {
            const previous = this.history().find(
                (item) => item.jobId === event.jobId,
            );
            if (previous && event.sequence <= previous.sequence) {
                this.acknowledgeEvent(socket, event);
            } else if (event.submissionId) {
                this.send(socket, {
                    type: 'stop_tracking',
                    protocolVersion: PROTOCOL_VERSION,
                    jobId: event.jobId,
                    submissionId: event.submissionId,
                });
            } else {
                this.send(socket, {
                    type: 'cancel',
                    protocolVersion: PROTOCOL_VERSION,
                    jobId: event.jobId,
                });
            }
            return;
        }
        if (event.sequence <= job.state.sequence) {
            this.acknowledgeEvent(socket, event);
            return;
        }
        if (!canTransition(job.state.state, event.state)) {
            globalThis.logger.warn(
                `Rejected invalid submission transition ${job.state.state} -> ${event.state}`,
            );
            return;
        }
        const acceptedEvent: SubmissionEvent = {
            ...event,
            testNumber: event.testNumber ?? job.state.testNumber,
            testTotal: event.testTotal ?? job.state.testTotal,
        };
        job.state = acceptedEvent;
        const history = this.persistHistory(job);
        this.publishEvent(acceptedEvent, history);
        this.acknowledgeEvent(socket, acceptedEvent);
        if (isTerminalState(acceptedEvent.state)) this.finalize(job);
    }

    private acknowledgeEvent(socket: WebSocket, event: SubmissionEvent): void {
        this.send(socket, {
            type: 'event_ack',
            protocolVersion: PROTOCOL_VERSION,
            jobId: event.jobId,
            sequence: event.sequence,
        });
    }

    private dispatchPending(socket?: WebSocket): void {
        this.expireJobs();
        const targets = socket ? [socket] : [...this.sockets];
        for (const job of this.jobs.values()) {
            if (isTerminalState(job.state.state)) continue;
            if (job.state.submissionId) continue;
            if (job.state.state === 'needs_user_action') continue;
            for (const target of targets) {
                this.send(target, {
                    type: 'submit_request',
                    protocolVersion: PROTOCOL_VERSION,
                    request: job.request,
                });
            }
        }
    }

    private expireJobs(): void {
        for (const job of this.jobs.values()) {
            if (
                !isTerminalState(job.state.state) &&
                job.expiresAt <= Date.now()
            ) {
                const event = this.nextEvent(job, 'expired');
                job.state = event;
                this.broadcast({
                    type: 'cancel',
                    protocolVersion: PROTOCOL_VERSION,
                    jobId: job.request.jobId,
                });
                const history = this.persistHistory(job);
                this.publishEvent(event, history);
                this.finalize(job);
            }
        }
    }

    private cancelUnsubmittedJobs(reason: string): void {
        for (const job of this.jobs.values()) {
            if (isTerminalState(job.state.state) || job.state.submissionId) {
                continue;
            }
            const event: SubmissionEvent = {
                ...this.nextEvent(job, 'cancelled'),
                submissionId: job.state.submissionId,
                detailUrl: job.state.detailUrl,
                verdict: reason,
            };
            job.state = event;
            const history = this.persistHistory(job);
            this.publishEvent(event, history);
            this.finalize(job);
        }
    }

    private nextEvent(
        job: StoredJob,
        state: SubmissionEvent['state'],
    ): SubmissionEvent {
        return {
            protocolVersion: PROTOCOL_VERSION,
            jobId: job.request.jobId,
            sequence: job.state.sequence + 1,
            state,
            timestamp: new Date().toISOString(),
        };
    }

    private latestActiveJob(): StoredJob | undefined {
        return [...this.jobs.values()]
            .filter((job) => !isTerminalState(job.state.state))
            .sort((a, b) =>
                b.request.createdAt.localeCompare(a.request.createdAt),
            )[0];
    }

    private finalize(job: StoredJob): void {
        job.request.sourceCode = '';
        const timer = setTimeout(() => {
            this.jobs.delete(job.request.jobId);
            this.cleanupTimers.delete(timer);
        }, 60_000);
        this.cleanupTimers.add(timer);
    }

    private persistHistory(job: StoredJob): SubmissionHistoryItem[] {
        if (this.deletedHistoryJobIds().has(job.state.jobId)) {
            return this.history();
        }
        const item: SubmissionHistoryItem = {
            jobId: job.state.jobId,
            sequence: job.state.sequence,
            state: job.state.state,
            submissionId: job.state.submissionId,
            verdict: job.state.verdict,
            score: job.state.score,
            testNumber: job.state.testNumber,
            testTotal: job.state.testTotal,
            timeMs: job.state.timeMs,
            memoryBytes: job.state.memoryBytes,
            detailUrl: job.state.detailUrl,
            timestamp: job.state.timestamp,
            oj: job.request.oj,
            problem: job.request.problem,
            language: job.request.language,
        };
        const history = this.history().filter(
            (old) => old.jobId !== item.jobId,
        );
        history.unshift(item);
        void this.context.workspaceState.update(
            HISTORY_KEY,
            history.slice(0, 20),
        );
        return history.slice(0, 20);
    }

    private publishEvent(
        event: SubmissionEvent,
        history = this.history(),
    ): void {
        if (this.deletedHistoryJobIds().has(event.jobId)) return;
        getJudgeViewProvider()?.extensionToJudgeViewMessage({
            command: 'submission-status',
            event,
            history,
        });
    }

    public async publishSnapshot(): Promise<void> {
        await this.historyMigration;
        getJudgeViewProvider()?.extensionToJudgeViewMessage({
            command: 'submission-snapshot',
            paired: await this.hasPairedBrowser(),
            connected: this.hasConnectedBrowser(),
            history: this.history(),
        });
    }

    private async publishConnectionStatus(): Promise<void> {
        if (this.disposed) return;
        try {
            const paired = await this.hasPairedBrowser();
            if (this.disposed) return;
            const connected = this.hasConnectedBrowser();
            this.statusBar.text = connected
                ? '$(radio-tower) exCPH：浏览器已连接'
                : '$(debug-disconnect) exCPH：等待浏览器自动连接';
            getJudgeViewProvider()?.extensionToJudgeViewMessage({
                command: 'submission-connection',
                paired,
                connected,
            });
        } catch (error) {
            this.reportAuthorizationError(error);
        }
    }

    private ping(): void {
        const now = Date.now();
        for (const socket of this.sockets) {
            if (now - (this.lastBrowserMessageAt.get(socket) ?? 0) > 45_000) {
                socket.terminate();
            }
        }
        this.broadcast({
            type: 'ping',
            protocolVersion: PROTOCOL_VERSION,
            sentAt: new Date().toISOString(),
        });
        this.expireJobs();
    }

    private broadcast(message: ServerMessage): void {
        for (const socket of this.sockets) this.send(socket, message);
    }

    private send(socket: WebSocket, message: ServerMessage): void {
        if (socket.readyState === WebSocket.OPEN)
            socket.send(JSON.stringify(message));
    }

    private closeSockets(code: number, reason: string): void {
        for (const socket of this.sockets) socket.close(code, reason);
        this.sockets.clear();
        this.socketTokenHashes.clear();
        this.cancelUnsubmittedJobs(
            '浏览器连接已变更；未取得提交编号的任务已取消，不会在重连后自动提交。',
        );
    }

    private assertAuthorizationAvailable(): void {
        if (this.disposed)
            throw new Error('exCPH 窗口服务已停止。');
        if (this.authorizationWatchFailed)
            throw new Error(
                'exCPH 授权监听失败，请重载当前窗口。',
            );
    }

    private refreshAuthorization(): void {
        if (this.disposed) return;
        try {
            this.assertAuthorizationAvailable();
            const expected = this.userService.browserTokenHash();
            let closed = false;
            for (const [socket, tokenHash] of this.socketTokenHashes) {
                if (expected && safeEqual(expected, tokenHash)) continue;
                socket.close(4001, 'Browser authorization changed');
                this.sockets.delete(socket);
                this.socketTokenHashes.delete(socket);
                closed = true;
            }
            if (closed && this.sockets.size === 0)
                this.cancelUnsubmittedJobs(
                    '浏览器授权已变更；未取得提交编号的任务已取消。',
                );
            this.authorizationErrorReported = false;
            void this.publishConnectionStatus();
        } catch (error) {
            this.reportAuthorizationError(error);
        }
    }

    private reportAuthorizationError(error: unknown): void {
        this.closeSockets(1011, 'Browser authorization unavailable');
        if (this.disposed || this.authorizationErrorReported) return;
        this.authorizationErrorReported = true;
        globalThis.logger.error(
            'exCPH user service authorization failed',
            error,
        );
        this.statusBar.text = '$(debug-disconnect) exCPH：共享授权状态不可用';
        getJudgeViewProvider()?.extensionToJudgeViewMessage({
            command: 'submission-connection',
            paired: false,
            connected: false,
        });
        void vscode.window.showErrorMessage(
            `exCPH 共享授权状态不可用，请检查当前系统用户的数据目录并重新加载窗口：${
                error instanceof Error ? error.message : String(error)
            }`,
        );
    }

    private deletedHistoryJobIds(): Set<string> {
        return new Set(
            this.context.workspaceState.get<string[]>(DELETED_HISTORY_KEY, []),
        );
    }
}

const sha256 = (value: string): string =>
    crypto.createHash('sha256').update(value).digest('hex');

const safeEqual = (left: string, right: string): boolean => {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const sanitizeHistoryItem = (
    item: SubmissionHistoryItem & Record<string, unknown>,
): SubmissionHistoryItem => ({
    jobId: item.jobId,
    sequence: item.sequence,
    // Browser backend <= 2.0.13 treated QOJ's final `100 ✓` score as a
    // rejected verdict. Correct only this unambiguous legacy record so an
    // already-finished AC is repaired without touching any other history.
    state:
        item.state === 'failed' && item.submissionId
            ? 'submitted'
            : item.oj === 'qoj' &&
                item.state === 'rejected' &&
                /^100(?:\.0+)?\s*[✓✔]$/.test(item.verdict?.trim() ?? '')
              ? 'accepted'
              : item.state,
    submissionId: item.submissionId,
    verdict:
        item.state === 'failed' && item.submissionId
            ? item.verdict ?? '已提交，结果跟踪中断'
            : item.verdict,
    score:
        item.score ??
        (item.oj === 'qoj' &&
        item.state === 'rejected' &&
        /^\d+(?:\.\d+)?$/.test(item.verdict?.trim() ?? '')
            ? Number(item.verdict)
            : undefined),
    testNumber: item.testNumber,
    testTotal: item.testTotal,
    timeMs: item.timeMs,
    // Chrome backend <= 2.0.37 could read AtCoder's source-size column
    // (for example 92 Byte) as memory. Real AtCoder memory usage is reported
    // in KiB/MB and cannot be a sub-KiB value, so hide only that impossible
    // legacy value while preserving all new correctly parsed records.
    memoryBytes:
        item.oj === 'pta' && item.timeMs === undefined
            ? undefined
            : item.oj === 'atcoder' &&
                typeof item.memoryBytes === 'number' &&
                item.memoryBytes < 1024
              ? undefined
              : item.memoryBytes,
    detailUrl: item.detailUrl,
    timestamp: item.timestamp,
    oj: item.oj,
    problem: item.problem,
    language: item.language,
});

const json = (
    res: http.ServerResponse,
    status: number,
    value: unknown,
): void => {
    res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
    });
    res.end(JSON.stringify(value));
};
