import { spawn, execFile } from 'child_process';
import { runProcess } from '../utils/runProcess';
import { LocalRun } from '../localRunController';
import { MockProcess } from './helpers/mockProcess';
import { prepareMemoryExecution } from '../utils/processMemory';

jest.mock('child_process');
jest.mock('../utils/processMemory');
const mockedSpawn = jest.mocked(spawn);

describe('Owned child process lifecycle', () => {
    let child: MockProcess;
    let groupKill: jest.SpyInstance;
    beforeEach(() => {
        jest.clearAllMocks();
        jest.useFakeTimers();
        child = new MockProcess();
        mockedSpawn.mockReturnValue(child);
        jest.mocked(prepareMemoryExecution).mockReturnValue(undefined);
        groupKill = jest.spyOn(process, 'kill').mockReturnValue(true);
        globalThis.logger = { error: jest.fn() };
    });
    afterEach(() => {
        groupKill.mockRestore();
        jest.useRealTimers();
    });

    test('monitor setup failure retries only before target execution, while preserving input', async () => {
        const finish = jest.fn(() => ({ retryWithoutMemory: true }));
        jest.mocked(prepareMemoryExecution).mockReturnValueOnce({
            command: 'monitor',
            args: ['report', 'program'],
            stop: () => true,
            finish,
        });
        const second = new MockProcess();
        mockedSpawn.mockReturnValueOnce(child).mockReturnValueOnce(second);
        const promise = runProcess('program', ['arg'], {
            input: 'input',
            measureMemory: true,
        });
        child.finish(125);
        second.stdout.write('ok');
        second.finish(0);
        expect(await promise).toMatchObject({ code: 0, stdout: 'ok' });
        expect(finish).toHaveBeenCalledTimes(1);
        expect(mockedSpawn).toHaveBeenLastCalledWith(
            'program',
            ['arg'],
            expect.any(Object),
        );
        expect(jest.getTimerCount()).toBe(0);
    });

    test('missing memory report never reruns an executed target', async () => {
        jest.mocked(prepareMemoryExecution).mockReturnValueOnce({
            command: 'monitor',
            args: [],
            stop: () => true,
            finish: () => ({}),
        });
        const promise = runProcess('program', [], { measureMemory: true });
        child.finish(42);
        expect(await promise).toMatchObject({ code: 42 });
        expect(mockedSpawn).toHaveBeenCalledTimes(1);
    });

    test('waits for close and drains stdout/stderr after exit', async () => {
        const promise = runProcess('program', [], { input: 'input' });
        let completed = false;
        void promise.then(() => {
            completed = true;
        });
        child.emit('exit', 0, null);
        await Promise.resolve();
        expect(completed).toBe(false);
        child.stdout.write('late output');
        child.stderr.write('late diagnostic');
        child.emit('close', 0, null);
        expect(await promise).toMatchObject({
            code: 0,
            stdout: 'late output',
            stderr: 'late diagnostic',
        });
    });

    test('decodes UTF-8 across chunk boundaries', async () => {
        const promise = runProcess('program', []);
        const bytes = Buffer.from('\u4e2d');
        child.stdout.write(bytes.subarray(0, 1));
        child.stdout.write(bytes.subarray(1));
        child.finish();
        expect((await promise).stdout).toBe('\u4e2d');
    });

    test.each(['EPIPE', 'EOF', 'ERR_STREAM_DESTROYED'])(
        'preserves a valid early exit when stdin emits %s',
        async (code) => {
            const promise = runProcess('program', []);
            child.stdin.emit(
                'error',
                Object.assign(new Error('closed'), { code }),
            );
            child.stdout.write('ok');
            child.finish();
            expect(await promise).toMatchObject({ stdout: 'ok', code: 0 });
            expect((await promise).error).toBeUndefined();
        },
    );

    test('reports unexpected stdin failure without an unhandled event', async () => {
        const promise = runProcess('program', []);
        child.stdin.emit(
            'error',
            Object.assign(new Error('bad input'), { code: 'EIO' }),
        );
        child.finish(null, 'SIGTERM');
        expect((await promise).error).toContain('bad input');
    });

    test('spawn failure settles on close and preserves launch error', async () => {
        Object.defineProperty(child, 'pid', { value: undefined });
        const promise = runProcess('missing', [], { timeoutMs: 1000 });
        child.emit('error', new Error('ENOENT'));
        child.emit('close', -2, null);
        expect(await promise).toMatchObject({ code: null, error: 'ENOENT' });
        expect(jest.getTimerCount()).toBe(0);
    });

    test('synchronous spawn errors do not leak a timeout', async () => {
        mockedSpawn.mockImplementationOnce(() => {
            throw new Error('invalid args');
        });
        expect(
            await runProcess('program', [], { timeoutMs: 1000 }),
        ).toMatchObject({ code: null, error: 'Error: invalid args' });
        expect(jest.getTimerCount()).toBe(0);
    });

    test('a helper launch error never becomes the target exit code', async () => {
        jest.mocked(prepareMemoryExecution).mockReturnValueOnce({
            command: 'monitor',
            args: [],
            stop: () => true,
            finish: () => ({ launchErrorCode: 2 }),
        });
        const promise = runProcess('missing', [], { measureMemory: true });
        child.finish(125);
        const result = await promise;
        expect(result).toMatchObject({ code: null, signal: null });
        expect(result.error).toContain('Windows 错误 2');
        expect(result.exitDescription).toBeUndefined();
        expect(mockedSpawn).toHaveBeenCalledTimes(1);
    });

    test('a pre-cancelled job never launches a process', async () => {
        const run = new LocalRun('a.cpp');
        run.cancel();
        expect((await runProcess('program', [], { run })).cancelled).toBe(true);
        expect(mockedSpawn).not.toHaveBeenCalled();
    });

    test('user cancellation is not a testcase timeout and stays pending until close', async () => {
        const run = new LocalRun('a.cpp');
        const promise = runProcess('program', [], { run, timeoutMs: 3000 });
        run.cancel();
        if (process.platform === 'win32') {
            expect(execFile).toHaveBeenCalledWith(
                expect.stringMatching(/taskkill\.exe$/i),
                ['/pid', '43210', '/t', '/f'],
                expect.any(Object),
                expect.any(Function),
            );
        } else {
            expect(groupKill).toHaveBeenCalledWith(-43210, 'SIGTERM');
            jest.advanceTimersByTime(500);
            expect(groupKill).toHaveBeenCalledWith(-43210, 'SIGKILL');
        }
        child.finish(null, 'SIGTERM');
        expect(await promise).toMatchObject({
            cancelled: true,
            timeOut: false,
        });
        expect(jest.getTimerCount()).toBe(0);
    });

    test('timeout is distinct from cancellation and callbacks are removed after close', async () => {
        const run = new LocalRun('a.cpp');
        const promise = runProcess('program', [], { run, timeoutMs: 100 });
        jest.advanceTimersByTime(100);
        child.finish(null, 'SIGTERM');
        const result = await promise;
        expect(result.timeOut).toBe(true);
        expect(result.cancelled).toBeUndefined();
        run.cancel();
        expect(result.cancelled).toBeUndefined();
        expect(jest.getTimerCount()).toBe(0);
    });

    test('timeout settles when termination and stdio never report close', async () => {
        const kill = jest.spyOn(child, 'kill').mockReturnValue(true);
        const unref = jest.spyOn(child, 'unref').mockImplementation(() => {});
        const run = new LocalRun('a.cpp');
        const pending = runProcess('program', [], { run, timeoutMs: 100 });
        child.stdout.write('before timeout');
        jest.advanceTimersByTime(2100);
        const result = await pending;
        expect(result).toMatchObject({
            timeOut: true,
            stdout: 'before timeout',
        });
        expect(result.error).toContain('已停止等待');
        expect(kill).toHaveBeenCalledWith('SIGKILL');
        expect(unref).toHaveBeenCalled();
        expect(child.stdout.destroyed).toBe(true);
        expect(child.stderr.destroyed).toBe(true);
        run.cancel();
        expect(result.cancelled).toBeUndefined();
        child.finish(0);
        expect(result.code).not.toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('Stop also settles if a process never closes its pipes', async () => {
        jest.spyOn(child, 'kill').mockReturnValue(true);
        jest.spyOn(child, 'unref').mockImplementation(() => {});
        const run = new LocalRun('a.cpp');
        const pending = runProcess('program', [], { run });
        run.cancel();
        jest.advanceTimersByTime(2000);
        expect(await pending).toMatchObject({
            cancelled: true,
            timeOut: false,
        });
        expect(jest.getTimerCount()).toBe(0);
    });

    test('bounds combined stdout/stderr without splitting UTF-8 characters or judging a prefix', async () => {
        const pending = runProcess('program', [], { timeoutMs: 3000 });
        child.stdout.write('x'.repeat(4 * 1024 * 1024 - 2));
        child.stderr.write('中文');
        child.stdout.write('discarded');
        child.finish(0);
        const result = await pending;
        expect(result.stdout).toHaveLength(4 * 1024 * 1024 - 2);
        expect(result.stderr).toBe('');
        expect(result.outputLimitExceeded).toBe(true);
        expect(result.error).toContain('输出超过 4 MiB');
        expect(result.timeOut).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    test('discarded diagnostics are never decoded or retained and preserve process status', async () => {
        const stdoutEncoding = jest.spyOn(child.stdout, 'setEncoding');
        const stderrEncoding = jest.spyOn(child.stderr, 'setEncoding');
        const pending = runProcess('checker', [], { captureOutput: false });
        const stdout = Buffer.from([0xff, 0x80, 0xe4]);
        const stderr = Buffer.from([0xb8, 0xad, 0xff]);
        const stdoutDecode = jest.spyOn(stdout, 'toString');
        const stderrDecode = jest.spyOn(stderr, 'toString');
        child.stdout.write(stdout);
        child.stderr.write(stderr);
        child.finish(3);
        expect(await pending).toMatchObject({
            code: 3,
            stdout: '',
            stderr: '',
            stderrPresent: true,
        });
        expect(stdoutEncoding).not.toHaveBeenCalled();
        expect(stderrEncoding).not.toHaveBeenCalled();
        expect(stdoutDecode).not.toHaveBeenCalled();
        expect(stderrDecode).not.toHaveBeenCalled();
    });

    test('discarded raw diagnostics share the exact 4 MiB byte limit', async () => {
        const pending = runProcess('checker', [], { captureOutput: false });
        child.stdout.write(Buffer.alloc(4 * 1024 * 1024 - 1, 0xff));
        child.stderr.write(Buffer.from([0x80]));
        expect(jest.mocked(execFile)).not.toHaveBeenCalled();
        expect(groupKill).not.toHaveBeenCalled();
        child.stderr.write(Buffer.from([0x80]));
        child.finish(0);
        expect(await pending).toMatchObject({
            stdout: '',
            stderr: '',
            stderrPresent: true,
            outputLimitExceeded: true,
            timeOut: false,
        });
        expect(jest.getTimerCount()).toBe(0);
    });

    test('internal checker report capture has a smaller exact byte limit', async () => {
        const pending = runProcess('checker', [], { outputLimitBytes: 8 });
        child.stderr.write('12345678');
        expect(jest.mocked(execFile)).not.toHaveBeenCalled();
        expect(groupKill).not.toHaveBeenCalled();
        child.stderr.write('9');
        child.finish(0);
        expect(await pending).toMatchObject({
            stderr: '12345678',
            outputLimitExceeded: true,
        });
    });
});
