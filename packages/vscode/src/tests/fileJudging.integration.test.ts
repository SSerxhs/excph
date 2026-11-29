import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import type { Compilation } from '../compiler';
import type { Problem } from '../types';
import { getIgnoreSTDERRORPref, getSaveLocationPref } from '../preferences';
import { getProblem, getProbSaveLocation, saveProblem } from '../parser';
import { LocalRun } from '../localRunController';
import { judgeTestCase } from '../webview/processRunSingle';
import {
    deleteRunOutputFile,
    disposeRunOutputFiles,
} from '../utils/runOutputFiles';
import { bundledTestlibChecker } from '../utils/nativeFileChecker';
import { runTestCase } from '../executions';

jest.mock('../preferences', () => ({
    getSaveLocationPref: jest.fn(),
    getIgnoreSTDERRORPref: jest.fn(() => false),
    getTimeOutPref: () => 5000,
    getPythonCommand: () => process.execPath,
}));

describe('File testcase judging does not publish testcase/output bodies', () => {
    let directory: string;
    let srcPath: string;
    let program: Compilation;
    beforeEach(() => {
        directory = mkdtempSync(path.join(tmpdir(), 'excph-file-judge-'));
        srcPath = path.join(directory, 'main.js');
        const compiled = path.join(directory, 'compilation');
        mkdirSync(compiled);
        const binPath = path.join(compiled, 'main.js');
        writeFileSync(srcPath, 'process.stdin.pipe(process.stdout)');
        writeFileSync(binPath, readFileSync(srcPath));
        program = {
            srcPath,
            binPath,
            onlineJudge: false,
            outputArg: '',
            language: {
                name: 'js',
                compiler: process.execPath,
                args: [],
                skipCompile: true,
            },
            dispose: () => rmSync(compiled, { recursive: true, force: true }),
        };
        jest.mocked(getSaveLocationPref).mockReturnValue(directory);
        jest.mocked(getIgnoreSTDERRORPref).mockReturnValue(false);
        globalThis.logger = { error: jest.fn(), warn: jest.fn() };
    });
    afterEach(() => {
        disposeRunOutputFiles();
        rmSync(directory, { recursive: true, force: true });
    });

    const problemWithFiles = (
        input: Buffer,
        output: Buffer,
        checker = '',
    ): Problem => {
        const problem: Problem = {
            name: 'file testcase',
            url: '',
            srcPath,
            group: 'local',
            timeLimit: 5000,
            memoryLimit: 256,
            interactive: false,
            customCheckerPath: checker,
            tests: [{ id: 1, input: '', output: '', storage: 'file' }],
        };
        saveProblem(srcPath, problem, new Map([[1, { input, output }]]));
        return getProblem(srcPath)!;
    };

    test('raw input is judged and the output survives compilation disposal', async () => {
        const bytes = Buffer.from([0, 255, 128, 13, 10, 228, 184, 173, 10]);
        const problem = problemWithFiles(bytes, bytes);
        const checking = jest.fn();
        const result = await judgeTestCase(
            program,
            problem,
            problem.tests[0],
            new LocalRun(srcPath),
            checking,
        );
        expect(result).toMatchObject({ pass: true, code: 0, stdout: '' });
        expect(result.expectedOutput).toBeUndefined();
        expect(result.diff).toBeUndefined();
        expect(result.checkerRun).toMatchObject({
            stdout: '',
            stderr: '',
            code: 0,
        });
        expect(checking).toHaveBeenCalledTimes(1);
        expect(path.dirname(result.stdoutFile!)).toBe(
            path.join(directory, '.cph', 'o'),
        );
        expect(path.basename(result.stdoutFile!)).toMatch(
            /^[a-f0-9]{16}\.out$/,
        );
        program.dispose();
        expect(existsSync(program.binPath)).toBe(false);
        expect(readFileSync(result.stdoutFile!)).toEqual(bytes);
    }, 10000);

    test('a cancelled run allocates no output file', async () => {
        const run = new LocalRun(srcPath);
        run.cancel();
        const result = await runTestCase(program, '', run, undefined, {
            fileOutput: true,
        });
        expect(result.cancelled).toBe(true);
        expect(result.stdoutFile).toBeUndefined();
        expect(existsSync(path.join(directory, '.cph', 'o'))).toBe(false);
    });

    test('an input open failure releases the preallocated output file', async () => {
        const result = await runTestCase(
            program,
            '',
            new LocalRun(srcPath),
            undefined,
            { inputFile: path.join(directory, 'missing.in'), fileOutput: true },
        );
        expect(result.code).toBeNull();
        expect(result.error).toContain('无法打开测试点数据文件');
        expect(result.stdoutFile).toBeUndefined();
        expect(existsSync(path.join(directory, '.cph', 'o'))).toBe(false);
    });

    test('Stop retains closed source-local output until its owned file is released', async () => {
        const bytes = Buffer.from([0, 255, 128]);
        writeFileSync(
            program.binPath,
            'process.stdout.write(Buffer.from([0,255,128]));setInterval(()=>{},1000)',
        );
        const problem = problemWithFiles(Buffer.alloc(0), bytes);
        const run = new LocalRun(srcPath);
        const pending = judgeTestCase(
            program,
            problem,
            problem.tests[0],
            run,
            () => {},
        );
        const outputDirectory = path.join(directory, '.cph', 'o');
        const outputFile = path.join(
            outputDirectory,
            readdirSync(outputDirectory)[0],
        );
        try {
            const deadline = Date.now() + 4000;
            while (statSync(outputFile).size < bytes.length) {
                if (Date.now() > deadline)
                    throw new Error('No output before cancellation');
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
        } finally {
            run.cancel();
        }
        const result = await pending;
        expect(result).toMatchObject({
            cancelled: true,
            pass: null,
            stdout: '',
            stdoutFile: outputFile,
        });
        expect(readFileSync(outputFile)).toEqual(bytes);
        deleteRunOutputFile(outputFile);
        expect(existsSync(outputFile)).toBe(false);
        expect(existsSync(outputDirectory)).toBe(false);
        expect(existsSync(problem.tests[0].inputFile!)).toBe(true);
    }, 10000);

    test.each([
        ['1', '2', false, undefined],
        [
            '1 invalid',
            '2',
            bundledTestlibChecker() ? false : null,
            bundledTestlibChecker() ? undefined : 'ERR',
        ],
        ['9223372036854775807', '9223372036854775807', true, undefined],
    ] as const)(
        'ncmp normally judges expected=%s, actual=%s',
        async (expected, actual, pass, checkerVerdict) => {
            const problem = problemWithFiles(
                Buffer.from(actual),
                Buffer.from(expected),
                'builtin:ncmp',
            );
            const result = await judgeTestCase(
                program,
                problem,
                problem.tests[0],
                new LocalRun(srcPath),
                () => {},
            );
            expect(result.pass).toBe(pass);
            expect(result.checkerVerdict).toBe(checkerVerdict);
            expect(result.stdout).toBe('');
            expect(result.expectedOutput).toBeUndefined();
            expect(result.checkerRun?.stdout).toBe('');
            expect(readFileSync(result.stdoutFile!, 'utf8')).toBe(actual);
        },
        10000,
    );

    test('external checkers receive existing raw files and retain only their verdict', async () => {
        const checker = path.join(directory, 'checker.js');
        writeFileSync(
            checker,
            'const fs=require("fs");const a=fs.readFileSync(process.argv[2]),b=fs.readFileSync(process.argv[3]);console.log("private checker diagnostics");console.error("private stderr diagnostics");process.exit(a.equals(b)?0:1)',
        );
        const bytes = Buffer.from([255, 0, 128, 10]);
        const problem = problemWithFiles(
            bytes,
            Buffer.from('unused expected'),
            checker,
        );
        const result = await judgeTestCase(
            program,
            problem,
            problem.tests[0],
            new LocalRun(srcPath),
            () => {},
        );
        expect(result.pass).toBe(true);
        expect(result.checkerRun).toMatchObject({
            code: 0,
            stdout: '',
            stderr: '',
        });
        expect(result.expectedOutput).toBeUndefined();
        expect(readFileSync(problem.tests[0].inputFile!)).toEqual(bytes);
        expect(readFileSync(result.stdoutFile!)).toEqual(bytes);
        expect(JSON.stringify(result)).not.toContain(
            'private checker diagnostics',
        );
        expect(JSON.stringify(result)).not.toContain(
            'private stderr diagnostics',
        );
    }, 10000);

    test.each([false, true])(
        'file stderr preserves AC and its warning without retaining the body (ignore=%s)',
        async (ignore) => {
            jest.mocked(getIgnoreSTDERRORPref).mockReturnValue(ignore);
            writeFileSync(
                program.binPath,
                'process.stderr.write("private contestant stderr".repeat(10000));process.stdin.pipe(process.stdout)',
            );
            const problem = problemWithFiles(
                Buffer.from('1\n'),
                Buffer.from('1\n'),
            );
            const result = await judgeTestCase(
                program,
                problem,
                problem.tests[0],
                new LocalRun(srcPath),
                () => {},
            );
            expect(result).toMatchObject({
                pass: true,
                runtimeError: false,
                stdout: '',
                stderr: '',
                stderrPresent: true,
                stderrWarning: !ignore,
            });
            expect(JSON.stringify(result)).not.toContain(
                'private contestant stderr',
            );
        },
        10000,
    );

    test.each([0, 1])(
        'file external checker counts raw report bytes at the combined limit (extra=%s)',
        async (extra) => {
            const checker = path.join(directory, 'large-checker.js');
            writeFileSync(
                checker,
                `process.stdout.write(Buffer.alloc(3*1024*1024,255));process.stderr.write(Buffer.alloc(1024*1024+${extra},128));`,
            );
            const problem = problemWithFiles(
                Buffer.from('1'),
                Buffer.from('1'),
                checker,
            );
            const result = await judgeTestCase(
                program,
                problem,
                problem.tests[0],
                new LocalRun(srcPath),
                () => {},
            );
            expect(result.checkerRun).toMatchObject({
                stdout: '',
                stderr: '',
                stderrPresent: true,
            });
            expect(result.pass).toBe(extra ? null : true);
            if (extra) {
                expect(result.checkerRun?.outputLimitExceeded).toBe(true);
                expect(result.checkerError).toBe('判题脚本运行失败。');
                expect(result.checkerRun?.error).toBe('判题脚本运行失败。');
            } else {
                expect(result.checkerRun?.outputLimitExceeded).toBeUndefined();
                expect(result.checkerError).toBeUndefined();
            }
            expect(JSON.stringify(result).length).toBeLessThan(2000);
        },
        10000,
    );

    test('legacy single-sided file metadata still uses its inline expected answer', async () => {
        const problem = problemWithFiles(
            Buffer.from('1\n'),
            Buffer.from('1\n'),
        );
        const stored = JSON.parse(
            readFileSync(getProbSaveLocation(srcPath), 'utf8'),
        );
        delete stored.tests[0].outputFile;
        stored.tests[0].output = '1\n';
        writeFileSync(getProbSaveLocation(srcPath), JSON.stringify(stored));
        const legacy = {
            id: 1,
            input: '',
            output: '',
            storage: 'file' as const,
        };
        const result = await judgeTestCase(
            program,
            problem,
            legacy,
            new LocalRun(srcPath),
            () => {},
        );
        expect(result.pass).toBe(true);
        expect(result.expectedOutput).toBeUndefined();
    }, 10000);

    test('inline checker files are private and removed after the checker finishes', async () => {
        const checker = path.join(directory, 'inline-checker.js');
        writeFileSync(
            checker,
            'const fs=require("fs"),path=require("path"),a=process.argv[2],b=process.argv[3],d=path.dirname(a);console.log(JSON.stringify({a,b,d,dirMode:fs.statSync(d).mode&511,inputMode:fs.statSync(a).mode&511,outputMode:fs.statSync(b).mode&511,input:fs.readFileSync(a,"utf8"),output:fs.readFileSync(b,"utf8")}))',
        );
        const problem = problemWithFiles(
            Buffer.from('1'),
            Buffer.from('1'),
            checker,
        );
        const inline = {
            id: 1,
            input: 'private input',
            output: 'unused expected',
        };
        const result = await judgeTestCase(
            program,
            problem,
            inline,
            new LocalRun(srcPath),
            () => {},
        );
        expect(result.pass).toBe(true);
        const report = JSON.parse(result.checkerRun!.stdout);
        expect(report.input).toBe('private input');
        expect(report.output).toBe('private input');
        expect(path.dirname(report.a)).toBe(report.d);
        expect(path.dirname(report.b)).toBe(report.d);
        expect(path.basename(report.d)).toMatch(/^excph-checker-/);
        if (process.platform !== 'win32') {
            expect(report.dirMode).toBe(0o700);
            expect(report.inputMode).toBe(0o600);
            expect(report.outputMode).toBe(0o600);
        }
        expect(existsSync(report.a)).toBe(false);
        expect(existsSync(report.b)).toBe(false);
        expect(existsSync(report.d)).toBe(false);
    }, 10000);

    test('a missing cache input reports an error without allocating an output file', async () => {
        const problem = problemWithFiles(Buffer.from('1'), Buffer.from('1'));
        rmSync(problem.tests[0].inputFile!);
        const result = await judgeTestCase(
            program,
            problem,
            problem.tests[0],
            new LocalRun(srcPath),
            () => {},
        );
        expect(result.runtimeError).toBe(true);
        expect(result.code).toBeNull();
        expect(result.stdoutFile).toBeUndefined();
        expect(result.error).toContain('不存在');
    });
});
