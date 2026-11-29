import { randomBytes } from 'crypto';

export class RunCancelledError extends Error {
    constructor() {
        super('Local run cancelled.');
    }
}

export class RunBusyError extends Error {
    constructor() {
        super(
            'A local run is already active. Stop it before starting another.',
        );
    }
}

export class LocalRun {
    readonly id = randomBytes(12).toString('hex');
    private stopped = false;
    private readonly listeners = new Set<() => void>();

    constructor(readonly srcPath: string) {}

    get cancelled(): boolean {
        return this.stopped;
    }

    checkCancelled(): void {
        if (this.stopped) throw new RunCancelledError();
    }

    onCancel(listener: () => void): () => void {
        if (this.stopped) {
            listener();
        } else {
            this.listeners.add(listener);
        }
        return () => this.listeners.delete(listener);
    }

    interruptCurrent(): void {
        for (const listener of this.listeners) listener();
        this.listeners.clear();
    }

    cancel(): void {
        if (this.stopped) return;
        this.stopped = true;
        this.interruptCurrent();
    }
}

export class LocalRunController {
    private current?: LocalRun;

    get active(): LocalRun | undefined {
        return this.current;
    }

    async run<T>(
        srcPath: string,
        task: (run: LocalRun) => Promise<T>,
    ): Promise<T> {
        if (this.current) throw new RunBusyError();
        const run = new LocalRun(srcPath);
        this.current = run;
        try {
            return await task(run);
        } finally {
            this.current = undefined;
        }
    }

    cancel(): void {
        this.current?.cancel();
    }

    interruptCurrent(): void {
        this.current?.interruptCurrent();
    }
}
