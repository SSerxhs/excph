import crypto from 'crypto';
import type {
    ContestReference,
    ParsedTask,
    ServerMessage,
} from '@cph/protocol';

type PendingContest = {
    resolve: (tasks: ParsedTask[]) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
};

export class ContestRequestBroker {
    private readonly pending = new Map<string, PendingContest>();

    public constructor(
        private readonly send: (message: ServerMessage) => void,
        private readonly timeoutMs = 5 * 60_000,
    ) {}

    public request(contest: ContestReference): Promise<ParsedTask[]> {
        const requestId = crypto.randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(requestId);
                reject(
                    new Error(
                        '浏览器导入比赛超时。',
                    ),
                );
            }, this.timeoutMs);
            this.pending.set(requestId, { resolve, reject, timer });
            this.send({
                type: 'contest_request',
                protocolVersion: 1,
                requestId,
                contest,
            });
        });
    }

    public accept(
        requestId: string,
        ok: boolean,
        tasks: ParsedTask[] | undefined,
        error: string | undefined,
    ): boolean {
        const request = this.pending.get(requestId);
        if (!request) return false;
        clearTimeout(request.timer);
        this.pending.delete(requestId);
        if (ok && tasks) request.resolve(tasks);
        else request.reject(new Error(error ?? '导入比赛失败。'));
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
