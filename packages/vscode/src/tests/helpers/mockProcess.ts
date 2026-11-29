import type { ChildProcessWithoutNullStreams } from 'child_process';
import { PassThrough } from 'stream';
const { ChildProcess } =
    jest.requireActual<typeof import('child_process')>('child_process');

export class MockProcess extends ChildProcess {
    stdin = new PassThrough();
    stdout = new PassThrough();
    stderr = new PassThrough();
    stdio: ChildProcessWithoutNullStreams['stdio'] = [
        this.stdin,
        this.stdout,
        this.stderr,
        undefined,
        undefined,
    ];

    constructor() {
        super();
        Object.defineProperty(this, 'pid', { value: 43210, configurable: true });
    }

    finish(code: number | null = 0, signal: NodeJS.Signals | null = null) {
        Object.defineProperty(this, 'exitCode', {
            value: code,
            configurable: true,
        });
        Object.defineProperty(this, 'signalCode', {
            value: signal,
            configurable: true,
        });
        this.emit('exit', code, signal);
        this.emit('close', code, signal);
    }
}
