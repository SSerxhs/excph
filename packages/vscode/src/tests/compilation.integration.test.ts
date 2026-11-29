import path from 'path';
import { tmpdir } from 'os';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { createCompilation, compileFile, setOnlineJudgeEnv } from '../compiler';
import { runTestCase } from '../executions';
import { getLanguage, ocWrite } from '../utils';
import { getSaveLocationPref } from '../preferences';
import { LocalRun } from '../localRunController';
import type { Language } from '../types';
import { parseCommandArguments } from '../commandArguments';

jest.mock('vscode', () => ({}), { virtual: true });
jest.mock('../languageSettingsStore', () => ({ getLanguageProfiles: () => ({}) }));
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
    getTimeOutPref: () => 5000,
}));

const framework = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const nativeCsc = path.join(framework, 'csc.exe');
const nativeCSharpTest = process.platform === 'win32' && existsSync(nativeCsc) ? test : test.skip;
nativeCSharpTest('native Windows C# compiles source and reference paths containing spaces without a shell', async () => {
    globalThis.logger = { error: jest.fn(), log: jest.fn() };
    // Framework csc cannot create its output temporary file past MAX_PATH.
    // Keep this quoting regression independent of that legacy compiler limit.
    const fixtureRoot = path.resolve(__dirname, '..', '..', '.cph');
    mkdirSync(fixtureRoot, { recursive: true });
    const directory = mkdtempSync(path.join(fixtureRoot, 'excph-native-csharp-'));
    const srcPath = path.join(directory, 'My Source.cs');
    const references = path.join(directory, 'My SDK references');
    mkdirSync(references);
    const reference = path.join(references, 'System.Core.dll');
    copyFileSync(path.join(framework, 'System.Core.dll'), reference);
    writeFileSync(srcPath, 'class Program { static void Main(){System.Console.WriteLine("quoted C# paths");} }');
    jest.mocked(getLanguage).mockReturnValue({
        name: 'csharp', compiler: nativeCsc, skipCompile: false,
        args: parseCommandArguments(`-noconfig -nologo -utf8output -reference:"${reference}"`),
    });
    jest.mocked(getSaveLocationPref).mockReturnValue(directory);
    setOnlineJudgeEnv(false);
    const run = new LocalRun(srcPath);
    const deadline = setTimeout(() => run.cancel(), 10000);
    try {
        const program = createCompilation(srcPath);
        if (!(await compileFile(program, run)))
            throw new Error(jest.mocked(ocWrite).mock.calls.map((call) => call[0]).join('\n'));
        expect(execFileSync(program.binPath, [], { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim())
            .toBe('quoted C# paths');
    } finally {
        clearTimeout(deadline);
        run.cancel();
        const absolute = path.resolve(directory);
        if (path.dirname(absolute) !== fixtureRoot || !path.basename(absolute).startsWith('excph-native-csharp-'))
            throw new Error('Unsafe C# fixture cleanup');
        rmSync(absolute, { recursive: true, force: true });
    }
}, 20000);

const suite =
    process.env.EXCPH_TEST_TOOLCHAINS === '1' ? describe : describe.skip;
suite('Opt-in installed compiler smoke tests', () => {
    const fixtures: { language: Language; file: string; source: string }[] = [
        {
            language: {
                name: 'cpp',
                compiler: 'g++',
                args: ['-O2'],
                skipCompile: false,
            },
            file: 'main.cpp',
            source: '#include <iostream>\nint main(){std::cout << 42 << "\\n";}\n',
        },
        {
            language: {
                name: 'java',
                compiler: 'javac',
                args: [],
                skipCompile: false,
            },
            file: 'Main.java',
            source: 'public class Main { static class Helper { static int value=42; } public static void main(String[] args){System.out.println(Helper.value);} }\n',
        },
        {
            language: {
                name: 'csharp',
                compiler: 'dotnet',
                args: [],
                skipCompile: false,
            },
            file: 'Main.cs',
            source: '#if ONLINE_JUDGE\nSystem.Console.WriteLine(args.Length == 0 ? 42 : -1);\n#else\nSystem.Console.WriteLine(-2);\n#endif\n',
        },
    ];
    test.each(fixtures)(
        '$language.name compiles, runs and preserves its reusable cache and source',
        async (fixture) => {
            jest.clearAllMocks();
            globalThis.logger = { error: jest.fn(), log: jest.fn() };
            const directory = mkdtempSync(
                path.join(tmpdir(), 'excph-toolchain-test-'),
            );
            const srcPath = path.join(directory, fixture.file);
            writeFileSync(srcPath, fixture.source);
            jest.mocked(getLanguage).mockReturnValue(fixture.language);
            jest.mocked(getSaveLocationPref).mockReturnValue(directory);
            setOnlineJudgeEnv(true);
            const program = createCompilation(srcPath);
            const run = new LocalRun(srcPath);
            const deadline = setTimeout(() => run.cancel(), 45000);
            try {
                const success = await compileFile(program, run);
                if (!success) {
                    throw new Error(
                        jest
                            .mocked(ocWrite)
                            .mock.calls.map(([text]) => text)
                            .join('\n'),
                    );
                }
                const result = await runTestCase(program, '', run);
                expect(result).toMatchObject({ code: 0, timeOut: false });
                expect(result.stdout.trim()).toBe('42');
                expect(result.error).toBeUndefined();
                program.dispose();
                expect(existsSync(srcPath)).toBe(true);
                const cached = createCompilation(srcPath);
                expect(cached.cacheHit).toBe(true);
                const cachedResult = await runTestCase(cached, '', new LocalRun(srcPath));
                expect(cachedResult).toMatchObject({ code: 0, timeOut: false });
                expect(cachedResult.stdout.trim()).toBe('42');
                cached.dispose();
            } finally {
                clearTimeout(deadline);
                program.dispose();
                rmSync(directory, { recursive: true, force: true });
                setOnlineJudgeEnv(false);
            }
        },
        60000,
    );
});
