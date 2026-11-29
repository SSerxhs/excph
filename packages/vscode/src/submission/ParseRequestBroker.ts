import crypto from 'crypto';
import type { ParsedTask, ServerMessage } from '@cph/protocol';

type PendingParse = {
    resolve: (task: ParsedTask) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
};

export class ParseRequestBroker {
    private readonly pending = new Map<string, PendingParse>();

    public constructor(
        private readonly send: (message: ServerMessage) => void,
        private readonly timeoutMs = 30_000,
    ) {}

    public request(): Promise<ParsedTask> {
        const requestId = crypto.randomUUID();
        return new Promise<ParsedTask>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(requestId);
                reject(
                    new Error(
                        '浏览器解析题目超时（30 秒）。',
                    ),
                );
            }, this.timeoutMs);
            this.pending.set(requestId, { resolve, reject, timer });
            this.send({
                type: 'parse_request',
                protocolVersion: 1,
                requestId,
            });
        });
    }

    public accept(
        requestId: string,
        ok: boolean,
        task: ParsedTask | undefined,
        error: string | undefined,
    ): boolean {
        const request = this.pending.get(requestId);
        if (!request) return false;
        clearTimeout(request.timer);
        this.pending.delete(requestId);
        if (ok && task) request.resolve(task);
        else request.reject(new Error(error ?? '浏览器解析题目失败。'));
        return true;
    }

    public dispose(message = 'exCPH 浏览器后端已停止。'): void {
        for (const request of this.pending.values()) {
            clearTimeout(request.timer);
            request.reject(new Error(message));
        }
        this.pending.clear();
    }
}
