import * as vscode from 'vscode';
import http from 'http';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { WebSocket } from 'ws';
import { BROKER_VERSION } from './WindowBroker';
import { UserServiceState } from './UserServiceState';

const PORT = 27121;
export class WindowClient implements vscode.Disposable {
    private readonly id = crypto.randomUUID();
    private socket?: WebSocket;
    private timer?: NodeJS.Timeout;
    private disposed = false;
    private warned = false;
    private warningTimer?: NodeJS.Timeout;
    private lastConnectionError?: unknown;
    private secret = '';
    private readonly focusListener: vscode.Disposable;
    private readonly secretFile: string;

    constructor(
        private readonly context: Pick<vscode.ExtensionContext, 'extensionUri'>,
        private readonly port: number,
        private readonly userService: UserServiceState,
        private readonly brokerPort = PORT,
    ) {
        this.secretFile = userService.secretFile;
        this.focusListener = vscode.window.onDidChangeWindowState((state) => {
            if (this.socket?.readyState === WebSocket.OPEN)
                this.socket.send(
                    JSON.stringify({ type: 'focus', focused: state.focused }),
                );
        });
    }

    async start(): Promise<void> {
        this.secret = await this.userService.registrationSecret();
        await this.connect();
    }

    dispose(): void {
        this.disposed = true;
        clearTimeout(this.timer);
        clearTimeout(this.warningTimer);
        this.focusListener.dispose();
        this.socket?.close();
        this.secret = '';
    }

    private async connect() {
        if (this.disposed) return;
        try {
            const health = await this.health();
            if (health !== undefined && health !== BROKER_VERSION) {
                throw new Error(
                    `端口 ${this.brokerPort} 被旧版 exCPH 窗口或其他程序占用，请先重载旧版窗口。`,
                );
            }
            if (health === undefined) await this.launchBroker();
            if (this.disposed) return;
            const socket = new WebSocket(
                `ws://127.0.0.1:${this.brokerPort}/cph-window/control`,
                {
                    headers: { authorization: `Bearer ${this.secret}` },
                    handshakeTimeout: 5000,
                },
            );
            this.socket = socket;
            socket.on('open', () =>
                socket.send(
                    JSON.stringify({
                        type: 'register',
                        id: this.id,
                        port: this.port,
                        title: (vscode.workspace.name ?? 'VS Code').slice(
                            0,
                            200,
                        ),
                        focused: vscode.window.state.focused,
                    }),
                ),
            );
            socket.on('message', (raw) => {
                try {
                    const data = JSON.parse(raw.toString()) as {
                        type: string;
                        brokerVersion: number;
                    };
                    if (
                        data.type !== 'registered' ||
                        data.brokerVersion !== BROKER_VERSION
                    )
                        throw new Error('本机共享服务版本不兼容');
                    this.warned = false;
                    clearTimeout(this.warningTimer);
                    this.warningTimer = undefined;
                    this.lastConnectionError = undefined;
                } catch (error) {
                    this.report(error);
                    socket.close();
                }
            });
            socket.on('error', (error) => this.report(error));
            socket.on('close', (code, reason) => {
                if ([1002, 1003, 1008].includes(code)) {
                    globalThis.logger.error(
                        'Window registration rejected',
                        code,
                        reason.toString(),
                    );
                    this.report(
                        new Error(`窗口注册被拒绝，请重载 VS Code 窗口。（${code}）`),
                    );
                }
                this.retry();
            });
        } catch (error) {
            this.report(error);
            this.retry();
        }
    }

    private retry() {
        clearTimeout(this.timer);
        if (!this.disposed)
            this.timer = setTimeout(() => void this.connect(), 3000);
    }

    private report(error: unknown) {
        globalThis.logger.error('Window broker connection failed', error);
        if (this.warned || this.disposed) return;
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (
            code &&
            ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'].includes(code)
        ) {
            this.lastConnectionError = error;
            if (!this.warningTimer)
                this.warningTimer = setTimeout(() => {
                    this.warningTimer = undefined;
                    this.showConnectionError(this.lastConnectionError);
                }, 10_000);
            return;
        }
        this.showConnectionError(error);
    }

    private showConnectionError(error: unknown) {
        if (this.warned || this.disposed) return;
        this.warned = true;
        const message = error instanceof Error ? error.message : String(error);
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        void vscode.window.showErrorMessage(
            message.includes('403')
                ? 'exCPH 共享服务拒绝了当前系统用户的注册凭据。请确认其他用户或旧版服务未占用 27121 端口。'
                : code
                  ? `exCPH 无法连接本机服务，正在重连；请重载 VS Code 窗口后重试。（${code}，127.0.0.1:${this.brokerPort}）`
                  : `exCPH 本机服务连接失败：${message}`,
        );
    }

    private health(): Promise<number | undefined> {
        return new Promise((resolve, reject) => {
            const request = http.get(
                `http://127.0.0.1:${this.brokerPort}/cph-window/health`,
                (response) => {
                    let body = '';
                    response.on('data', (data: Buffer) => {
                        body += data.toString();
                        if (body.length > 4096)
                            request.destroy(
                                new Error('本机共享服务响应无效'),
                            );
                    });
                    response.on('end', () => {
                        try {
                            resolve(
                                Number(JSON.parse(body).brokerVersion) || -1,
                            );
                        } catch {
                            resolve(-1);
                        }
                    });
                    response.on('error', reject);
                },
            );
            request.setTimeout(1500, () =>
                request.destroy(
                    Object.assign(new Error('本机共享服务响应超时'), {
                        code: 'ETIMEDOUT',
                    }),
                ),
            );
            request.on('error', (error: NodeJS.ErrnoException) => {
                if (error.code === 'ECONNREFUSED') resolve(undefined);
                else reject(error);
            });
        });
    }

    private async launchBroker() {
        // The shared process must outlive its launching window; it exits when
        // the last registered window leaves, rather than owning any workspace.
        const child = spawn(
            process.execPath,
            [
                path.join(
                    this.context.extensionUri.fsPath,
                    'dist',
                    'window-broker.js',
                ),
                this.secretFile,
                String(this.brokerPort),
            ],
            {
                detached: true,
                stdio: 'ignore',
                windowsHide: true,
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            },
        );
        let launchError: Error | undefined;
        child.once('error', (error) => {
            launchError = error;
        });
        child.unref();
        for (let attempt = 0; attempt < 40 && !this.disposed; attempt++) {
            if (launchError) throw launchError;
            await new Promise((resolve) => setTimeout(resolve, 100));
            const health = await this.health();
            if (health === BROKER_VERSION) return;
            if (health !== undefined)
                throw new Error(
                    `端口 ${this.brokerPort} 已被其他程序占用。`,
                );
        }
        if (!this.disposed)
            throw new Error('无法启动 exCPH 共享窗口服务。');
    }
}
