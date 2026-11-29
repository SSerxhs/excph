import path from 'path';
import { tmpdir } from 'os';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import {
    createCompilation,
    compileFile,
    getFlags,
    Compilation,
} from '../compiler';
import { executionCommand, runTestCase } from '../executions';
import { getLanguage } from '../utils';
import { getSaveLocationPref } from '../preferences';
import { runProcess } from '../utils/runProcess';
import { LocalRun } from '../localRunController';
import type { Language, LangNames } from '../types';
import {
    createRunOutputFile,
    disposeRunOutputFiles,
} from '../utils/runOutputFiles';

jest.mock('vscode', () => ({}), { virtual: true });
jest.mock('../languageSettingsStore', () => ({
    getLanguageProfiles: () => ({}),
}));
jest.mock('../utils', () => ({
    getLanguage: jest.fn(),
    ocHide: jest.fn(),
    ocShow: jest.fn(),
    ocWrite: jest.fn(),
}));
jest.mock('../preferences', () => ({
    getSaveLocationPref: jest.fn(),
    getDefaultOnlineJudge: () => false,
    getCOutputArgPref: () => '-o',
    getCppOutputArgPref: () => '-o',
    getHideStderrorWhenCompiledOK: () => true,
    getTimeOutPref: () => 3000,
}));
jest.mock('../utils/runProcess');

const language = (name: LangNames, compiler: string = name): Language => ({
    name,
    compiler,
    args: [],
    skipCompile: ['python', 'js', 'ruby'].includes(name),
});

describe('Compilation artifacts and commands', () => {
    let directory: string;
    let programs: Compilation[];
    beforeEach(() => {
        jest.clearAllMocks();
        directory = mkdtempSync(path.join(tmpdir(), 'excph-compilation-test-'));
        programs = [];
        jest.mocked(getSaveLocationPref).mockReturnValue(directory);
        jest.mocked(getLanguage).mockReturnValue(language('cpp', 'g++'));
        jest.mocked(runProcess).mockResolvedValue({
            stdout: '',
            stderr: '',
            code: 0,
            signal: null,
            time: 1,
            timeOut: false,
        });
    });
    afterEach(() => {
        for (const program of programs) program.dispose();
        disposeRunOutputFiles();
        rmSync(directory, { recursive: true, force: true });
    });
    const create = (file = 'Main.cpp') => {
        const program = createCompilation(path.join(directory, file));
        programs.push(program);
        return program;
    };

    test.each([
        [undefined, 3000],
        [750, 750],
        [0, 100],
        [50, 100],
        [-1, 3000],
        [0.5, 3000],
        [Infinity, 3000],
        [2147483648, 3000],
    ])(
        'execution uses the problem timeout %s or configured default',
        async (override, expected) => {
            const program = create();
            await runTestCase(
                program,
                'input',
                new LocalRun(program.srcPath),
                override,
            );
            expect(runProcess).toHaveBeenCalledWith(
                program.binPath,
                [],
                expect.objectContaining({
                    timeoutMs: expected,
                    input: 'input',
                }),
            );
        },
    );
    test('matching source and compiler settings reuse a completed artifact', async () => {
        const first = create();
        writeFileSync(first.binPath, 'compiled output');
        expect(await compileFile(first, new LocalRun(first.srcPath))).toBe(
            true,
        );
        const second = create();
        expect(second.binPath).toBe(first.binPath);
        expect(second.cacheHit).toBe(true);
        expect(await compileFile(second, new LocalRun(second.srcPath))).toBe(
            true,
        );
        expect(runProcess).toHaveBeenCalledTimes(1);
        first.dispose();
        expect(existsSync(second.binPath)).toBe(true);
    });

    test('cached Java classes survive disposal and preserve neighboring files', () => {
        jest.mocked(getLanguage).mockReturnValue(language('java', 'javac'));
        const program = create('Main.java');
        const nested = path.join(
            path.dirname(program.binPath),
            'Main$Helper.class',
        );
        const neighbor = path.join(directory, 'Other.class');
        writeFileSync(program.binPath, 'main');
        writeFileSync(nested, 'helper');
        writeFileSync(neighbor, 'untouched');
        program.dispose();
        expect(existsSync(program.binPath)).toBe(true);
        expect(existsSync(nested)).toBe(true);
        expect(existsSync(neighbor)).toBe(true);
        expect(() => program.dispose()).not.toThrow();
    });

    test('source edits select a different cache entry', () => {
        const source = path.join(directory, 'Main.cpp');
        writeFileSync(source, 'int main() {}');
        const first = create();
        writeFileSync(source, 'int main() { return 1; }');
        const second = create();
        expect(second.binPath).not.toBe(first.binPath);
        expect(second.cacheHit).toBe(false);
    });

    test.each(['rebuild', 'failure', 'cancelled'])(
        '%s compilation cleanup preserves source-local run outputs',
        async (mode) => {
            const source = path.join(directory, 'Main.cpp');
            writeFileSync(source, 'int main() {}');
            const output = createRunOutputFile(source);
            writeFileSync(output, 'run output');
            const first = create();
            writeFileSync(first.binPath, 'compiled output');
            await compileFile(first, new LocalRun(source));
            writeFileSync(source, 'int main() { return 1; }');
            const second = create();
            const run = new LocalRun(source);
            if (mode === 'cancelled') {
                run.cancel();
                await expect(compileFile(second, run)).rejects.toThrow(
                    'cancelled',
                );
            } else {
                if (mode === 'failure')
                    jest.mocked(runProcess).mockResolvedValueOnce({
                        stdout: '',
                        stderr: '',
                        code: 1,
                        signal: null,
                        time: 0,
                        timeOut: false,
                    });
                else writeFileSync(second.binPath, 'rebuilt output');
                expect(await compileFile(second, run)).toBe(mode === 'rebuild');
            }
            first.dispose();
            second.dispose();
            expect(existsSync(output)).toBe(true);
            expect(path.dirname(output)).toBe(
                path.join(directory, '.cph', 'o'),
            );
        },
    );

    test.each(['python', 'js', 'ruby'] as const)(
        '%s cleanup never removes the source and flags precede the script',
        (name) => {
            jest.mocked(getLanguage).mockReturnValue({
                ...language(name),
                args: ['-flag'],
            });
            const program = create('source.txt');
            writeFileSync(program.srcPath, 'source');
            program.dispose();
            expect(existsSync(program.srcPath)).toBe(true);
            expect(executionCommand(program).args).toEqual([
                '-flag',
                program.srcPath,
            ]);
        },
    );

    test('C# dotnet has no fake stack argument and output is isolated from its project', () => {
        jest.mocked(getLanguage).mockReturnValue(language('csharp', 'dotnet'));
        const program = create('Main.cs');
        expect(program.projectPath).toBeDefined();
        expect(executionCommand(program).args).toEqual([]);
        expect(path.dirname(program.projectPath!)).not.toBe(program.binPath);
        expect(getFlags(program)).toContain(program.binPath);
    });

    test('native C# receives raw paths and parsed arguments without shell reinterpretation', async () => {
        const args = [
            '-reference:C:\\My SDK\\library.dll',
            '-define:NAME=hello world',
        ];
        jest.mocked(getLanguage).mockReturnValue({
            ...language('csharp', 'csc'),
            args,
        });
        const program = create('My Source.cs');
        expect(getFlags(program)).toEqual([
            `-out:${program.binPath}`,
            ...args,
            program.srcPath,
        ]);
        expect(await compileFile(program, new LocalRun(program.srcPath))).toBe(
            true,
        );
        expect(runProcess).toHaveBeenCalledWith(
            'csc',
            getFlags(program),
            expect.objectContaining({
                spawnOptions: {
                    cwd: path.dirname(program.srcPath),
                    shell: false,
                },
            }),
        );
    });

    test('explicit empty option values are passed to the compiler unchanged', () => {
        jest.mocked(getLanguage).mockReturnValue({
            ...language('cpp', 'g++'),
            args: ['-I', '', '-O2'],
        });
        const flags = getFlags(create());
        expect(
            flags.slice(flags.indexOf('-I'), flags.indexOf('-I') + 3),
        ).toEqual(['-I', '', '-O2']);
    });

    test('uses the JVM beside a configured javac and preserves Java class spelling', () => {
        jest.mocked(getLanguage).mockReturnValue(
            language('java', path.join(directory, 'jdk', 'javac.exe')),
        );
        const program = create('\u4e3b\u7c7b.java');
        expect(executionCommand(program)).toEqual({
            command: path.join(directory, 'jdk', 'java.exe'),
            args: ['-cp', path.dirname(program.binPath), '\u4e3b\u7c7b'],
        });
    });

    test('Go build flags precede the source file', () => {
        jest.mocked(getLanguage).mockReturnValue({
            ...language('go'),
            args: ['-trimpath'],
        });
        const program = create('main.go');
        expect(getFlags(program)).toEqual([
            'build',
            '-trimpath',
            '-o',
            program.binPath,
            program.srcPath,
        ]);
    });

    test.each([
        { code: null, signal: 'SIGTERM', error: undefined },
        { code: 1, signal: null, error: undefined },
        { code: 0, signal: null, error: 'stream error' },
    ])('compilation cannot succeed for %j', async (failure) => {
        jest.mocked(runProcess).mockResolvedValueOnce({
            stdout: '',
            stderr: 'diagnostic',
            time: 0,
            timeOut: false,
            ...failure,
        });
        const program = create();
        expect(await compileFile(program, new LocalRun(program.srcPath))).toBe(
            false,
        );
    });

    test('cancelled compilation never reaches the compiler', async () => {
        const program = create();
        const cacheDirectory = path.dirname(program.binPath);
        const run = new LocalRun(program.srcPath);
        run.cancel();
        await expect(compileFile(program, run)).rejects.toThrow('cancelled');
        expect(runProcess).not.toHaveBeenCalled();
        expect(existsSync(cacheDirectory)).toBe(false);
    });

    test('failed dotnet project creation does not copy or build stale source', async () => {
        jest.mocked(getLanguage).mockReturnValue(language('csharp', 'dotnet'));
        const program = create('Main.cs');
        jest.mocked(runProcess).mockResolvedValueOnce({
            stdout: '',
            stderr: '',
            time: 0,
            timeOut: false,
            code: null,
            signal: 'SIGTERM',
        });
        expect(await compileFile(program, new LocalRun(program.srcPath))).toBe(
            false,
        );
        expect(runProcess).toHaveBeenCalledTimes(1);
        expect(
            existsSync(
                path.join(path.dirname(program.projectPath!), 'Program.cs'),
            ),
        ).toBe(false);
    });
});
