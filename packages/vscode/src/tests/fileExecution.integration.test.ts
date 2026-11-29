import {
    existsSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { MAX_FILE_OUTPUT_BYTES, runProcess } from '../utils/runProcess';
import { LocalRun } from '../localRunController';

describe('Raw file subprocess execution', () => {
    let directory: string;
    let inputFile: string;
    let stdoutFile: string;
    beforeEach(() => {
        directory = mkdtempSync(path.join(tmpdir(), 'excph-file-run-'));
        inputFile = path.join(directory, 'input.in');
        stdoutFile = path.join(directory, 'actual.out');
        globalThis.logger = { error: jest.fn() };
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    test('file stdin and stdout preserve all bytes through the native memory helper', async () => {
        const input = Buffer.alloc(5 * 1024 * 1024);
        for (let index = 0; index < input.length; index += 1)
            input[index] = index % 256;
        writeFileSync(inputFile, input);
        const result = await runProcess(
            process.execPath,
            ['-e', 'process.stdin.pipe(process.stdout)'],
            {
                inputFile,
                stdoutFile,
                measureMemory: true,
                timeoutMs: 10000,
            },
        );
        expect(result).toMatchObject({
            code: 0,
            stdout: '',
            stdoutFile,
            timeOut: false,
        });
        expect(result.error).toBeUndefined();
        expect(result.outputLimitExceeded).toBeUndefined();
        expect(readFileSync(stdoutFile)).toEqual(input);
        if (process.platform === 'win32' && process.arch === 'x64')
            expect(result.peakMemoryBytes).toBeGreaterThan(0);
    }, 20000);

    test('an early successful exit does not treat a stopped file input as RE', async () => {
        writeFileSync(inputFile, Buffer.alloc(8 * 1024 * 1024, 1));
        const result = await runProcess(
            process.execPath,
            ['-e', 'process.stdout.write("ok")'],
            {
                inputFile,
                stdoutFile,
                timeoutMs: 5000,
            },
        );
        expect(result).toMatchObject({ code: 0, stdout: '', timeOut: false });
        expect(result.error).toBeUndefined();
        expect(readFileSync(stdoutFile, 'utf8')).toBe('ok');
    }, 10000);

    test('file output is bounded at 128 MiB and stops as OLE', async () => {
        const result = await runProcess(
            process.execPath,
            [
                '-e',
                'function write(){while(process.stdout.write(Buffer.alloc(65536, 255))) {}}process.stdout.on("drain",write);write();',
            ],
            { stdoutFile, measureMemory: true, timeoutMs: 15000 },
        );
        expect(result).toMatchObject({
            stdout: '',
            stdoutFile,
            outputLimitExceeded: true,
            timeOut: false,
        });
        expect(result.error).toContain('128 MiB');
        expect(statSync(stdoutFile).size).toBe(MAX_FILE_OUTPUT_BYTES);
        expect(readFileSync(stdoutFile).subarray(-32)).toEqual(
            Buffer.alloc(32, 255),
        );
    }, 25000);

    test('file stderr is discarded while its separate 4 MiB limit is enforced', async () => {
        const result = await runProcess(
            process.execPath,
            [
                '-e',
                'process.stdout.write("answer");function write(){while(process.stderr.write(Buffer.alloc(65536,255))) {}}process.stderr.on("drain",write);write();',
            ],
            { stdoutFile, timeoutMs: 5000 },
        );
        expect(result.outputLimitExceeded).toBe(true);
        expect(result.error).toContain('标准错误超过 4 MiB');
        expect(result.stderr).toBe('');
        expect(result.stderrPresent).toBe(true);
        expect(readFileSync(stdoutFile, 'utf8')).toBe('answer');
    }, 10000);

    test('an unreadable input fails before launching the target or creating output', async () => {
        const result = await runProcess(
            process.execPath,
            ['-e', 'process.stdout.write("launched")'],
            {
                inputFile,
                stdoutFile,
            },
        );
        expect(result.code).toBeNull();
        expect(result.error).toContain('无法打开测试点数据文件');
        expect(existsSync(stdoutFile)).toBe(false);
    });

    test('Stop closes a file output and retains its captured bytes', async () => {
        const run = new LocalRun('file-output-stop');
        const pending = runProcess(
            process.execPath,
            [
                '-e',
                'process.stdout.write(Buffer.from([0,255,128]));setInterval(()=>{},1000)',
            ],
            { stdoutFile, run, timeoutMs: 5000 },
        );
        setTimeout(() => run.cancel(), 300);
        const result = await pending;
        expect(result).toMatchObject({
            cancelled: true,
            timeOut: false,
            stdout: '',
            stdoutFile,
        });
        expect(readFileSync(stdoutFile)).toEqual(Buffer.from([0, 255, 128]));
    }, 10000);
});
