import { runProcess } from '../utils/runProcess';
import { LocalRun } from '../localRunController';
import { runtimeFailureDetails } from '../webview/localRunView';

describe('Owned real Node subprocesses', () => {
    beforeAll(() => {
        globalThis.logger = { error: jest.fn() };
    });

    test('a missing target has a launch error and no fabricated exit status', async () => {
        const result = await runProcess(
            `${process.execPath}.excph-nonexistent`,
            [],
            { timeoutMs: 3000 },
        );
        expect(result.code).toBeNull();
        expect(result.error).toContain('ENOENT');
        expect(runtimeFailureDetails({ ...result, id: 1, pass: false })?.exitCode)
            .toBeUndefined();
    }, 10000);

    test('collects the complete final output', async () => {
        const result = await runProcess(
            process.execPath,
            ['-e', 'process.stdout.write("x".repeat(256 * 1024));'],
            { timeoutMs: 5000 },
        );
        expect(result.code).toBe(0);
        expect(result.stdout).toBe('x'.repeat(256 * 1024));
        expect(result.error).toBeUndefined();
    }, 10000);

    test('a program may finish without consuming a large testcase', async () => {
        const result = await runProcess(
            process.execPath,
            ['-e', 'process.stdout.write("ok");'],
            { input: 'input'.repeat(256 * 1024), timeoutMs: 5000 },
        );
        expect(result).toMatchObject({ code: 0, stdout: 'ok', timeOut: false });
        expect(result.error).toBeUndefined();
    }, 10000);

    test('a silent nonzero exit retains its RE diagnostics', async () => {
        const result = await runProcess(
            process.execPath,
            ['-e', 'process.exit(42)'],
            { timeoutMs: 5000 },
        );
        expect(result).toMatchObject({
            code: 42,
            stdout: '',
            stderr: '',
            signal: null,
            timeOut: false,
        });
        expect(
            runtimeFailureDetails({ ...result, id: 1, pass: false }),
        ).toMatchObject({ exitCode: '42', unknownExit: false });
    }, 10000);

    test('Stop terminates only the owned child and resolves as cancelled', async () => {
        const run = new LocalRun('owned-node-test');
        const pending = runProcess(
            process.execPath,
            ['-e', 'setInterval(() => {}, 1000)'],
            { run },
        );
        run.cancel();
        const result = await pending;
        expect(result.cancelled).toBe(true);
        expect(result.timeOut).toBe(false);
    }, 10000);

    test('timeout remains separate from Stop', async () => {
        const result = await runProcess(
            process.execPath,
            ['-e', 'setInterval(() => {}, 1000)'],
            { timeoutMs: 100 },
        );
        expect(result.timeOut).toBe(true);
        expect(result.cancelled).toBeUndefined();
    }, 10000);

    test('continuous large output is bounded and terminates as output-limit exceeded', async () => {
        const result = await runProcess(
            process.execPath,
            [
                '-e',
                'function write(){while(process.stdout.write("x".repeat(16384))) {}} process.stdout.on("drain",write);write();',
            ],
            { timeoutMs: 5000 },
        );
        expect(result.outputLimitExceeded).toBe(true);
        expect(
            Buffer.byteLength(result.stdout + result.stderr),
        ).toBeLessThanOrEqual(4 * 1024 * 1024);
        expect(result.timeOut).toBe(false);
        expect(result.error).toContain('输出超过');
    }, 10000);
});

const memoryTest =
    process.platform === 'win32' && process.arch === 'x64' ? test : test.skip;
memoryTest(
    'memory measurement preserves arguments, raw streams, exit code and short allocation peaks',
    async () => {
        const args = ['', '中文 path', 'a"b', 'trailing\\', 'quote\\"tail'];
        const result = await runProcess(
            process.execPath,
            [
                '-e',
                'const b=Buffer.alloc(32*1024*1024,1);process.stdout.write(JSON.stringify(process.argv.slice(1)));process.stderr.write("diagnostic\\n");process.exit(42)',
                '--',
                ...args,
            ],
            { measureMemory: true, timeoutMs: 5000 },
        );
        expect(result).toMatchObject({
            code: 42,
            signal: null,
            stderr: 'diagnostic\n',
            timeOut: false,
        });
        expect(JSON.parse(result.stdout)).toEqual(args);
        expect(result.error).toBeUndefined();
        expect(result.peakMemoryBytes).toBeGreaterThan(32 * 1024 * 1024);
        expect(result.peakMemoryBytes).toBeLessThan(512 * 1024 * 1024);
    },
    10000,
);

memoryTest.each(['timeout', 'cancel'] as const)(
    'memory measurement settles on %s and keeps the peak',
    async (mode) => {
        const run = new LocalRun('memory-stop');
        const pending = runProcess(
            process.execPath,
            [
                '-e',
                'global.b=Buffer.alloc(32*1024*1024,1);setInterval(()=>{},1000)',
            ],
            {
                measureMemory: true,
                run,
                timeoutMs: mode === 'timeout' ? 500 : undefined,
            },
        );
        if (mode === 'cancel') setTimeout(() => run.cancel(), 500);
        const result = await pending;
        expect(result.timeOut).toBe(mode === 'timeout');
        expect(Boolean(result.cancelled)).toBe(mode === 'cancel');
        expect(result.peakMemoryBytes).toBeGreaterThan(32 * 1024 * 1024);
        expect(result.time).toBeLessThan(2500);
    },
    10000,
);

memoryTest(
    'measurement launch failures retain RE diagnostics and do not timeout',
    async () => {
        const result = await runProcess(
            'C:/excph-nonexistent/program.exe',
            [],
            { measureMemory: true, timeoutMs: 5000 },
        );
        expect(result.code).not.toBe(0);
        expect(result.code).toBeNull();
        expect(result.error).toContain('无法启动程序');
        expect(result.timeOut).toBe(false);
        expect(result.peakMemoryBytes).toBeUndefined();
    },
    10000,
);

memoryTest(
    'measured jobs release inherited pipes and terminate owned descendants',
    async () => {
        const result = await runProcess(
            process.execPath,
            [
                '-e',
                'const {spawn}=require("child_process");const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"inherit"});process.stdout.write(String(child.pid));child.unref();',
            ],
            { measureMemory: true, timeoutMs: 3000 },
        );
        expect(result).toMatchObject({ code: 0, timeOut: false });
        expect(result.error).toBeUndefined();
        expect(result.peakMemoryBytes).toBeGreaterThan(0);
        expect(() => process.kill(Number(result.stdout), 0)).toThrow();
    },
    10000,
);

memoryTest(
    'measured output overflow stops with OLE and retains bounded raw output',
    async () => {
        const result = await runProcess(
            process.execPath,
            [
                '-e',
                'function write(){while(process.stdout.write("x".repeat(16384))) {}}process.stdout.on("drain",write);write();',
            ],
            { measureMemory: true, timeoutMs: 5000 },
        );
        expect(result.outputLimitExceeded).toBe(true);
        expect(result.timeOut).toBe(false);
        expect(result.stdout.length).toBeLessThanOrEqual(4 * 1024 * 1024);
        expect(result.peakMemoryBytes).toBeGreaterThan(0);
    },
    10000,
);
