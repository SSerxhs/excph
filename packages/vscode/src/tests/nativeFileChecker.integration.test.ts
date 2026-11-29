import fs from 'fs';
import os from 'os';
import path from 'path';
import { BUILTIN_CHECKER_IDS } from '../builtinCheckers';
import { LocalRun } from '../localRunController';
import { runBuiltinFileChecker } from '../utils/builtinFileChecker';
import {
    bundledTestlibChecker,
    runNativeFileChecker,
} from '../utils/nativeFileChecker';

const nativeTest = bundledTestlibChecker() ? test : test.skip;

describe('Original bundled testlib file checkers', () => {
    let directory: string;
    let input: string;
    let expected: string;
    let actual: string;
    beforeEach(() => {
        directory = fs.mkdtempSync(
            path.join(os.tmpdir(), 'excph-testlib-test-'),
        );
        const unicode = path.join(directory, '中文-😀');
        fs.mkdirSync(unicode);
        input = path.join(unicode, '输入.in');
        expected = path.join(unicode, '预期.out');
        actual = path.join(unicode, '实际.out');
        fs.writeFileSync(input, 'private input');
        globalThis.logger = { error: jest.fn() };
    });
    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));
    const judge = (id: (typeof BUILTIN_CHECKER_IDS)[number]) =>
        runBuiltinFileChecker(
            id,
            { file: expected },
            { file: actual },
            undefined,
            { input: { file: input } },
        );

    nativeTest.each(BUILTIN_CHECKER_IDS.filter((id) => id !== 'trimcmp'))(
        '%s accepts matching data through Unicode borrowed paths',
        async (id) => {
            const value = id === 'nyesno' ? 'YES NO\n' : '1 2\n';
            fs.writeFileSync(expected, value);
            fs.writeFileSync(actual, value);
            const read = jest.spyOn(fs, 'readFileSync');
            const stream = jest.spyOn(fs, 'createReadStream');
            try {
                expect(await judge(id)).toMatchObject({
                    pass: true,
                    verdict: 'AC',
                    message: 'AC',
                });
                expect(read).not.toHaveBeenCalled();
                expect(stream).not.toHaveBeenCalled();
            } finally {
                read.mockRestore();
                stream.mockRestore();
            }
        },
    );

    nativeTest.each([
        [
            'lcmp',
            'private expected\n1\n',
            'private expected\n2\n',
            '第 2 行不同',
        ],
        ['wcmp', 'private expected 1', 'private expected 2', '第 3 项不同'],
        ['ncmp', '1 2\n', '1 3\n', '第 2 项不同'],
        ['nyesno', 'YES NO', 'YES YES', '第 2 项不同'],
        ['rcmp4', '1.0 2.0', '1.0 3.0', '第 2 项不同'],
        ['rcmp6', '1.0 2.0', '1.0 3.0', '第 2 项不同'],
        ['rcmp9', '1.0 2.0', '1.0 3.0', '第 2 项不同'],
    ] as const)(
        '%s exposes its original WA position without report excerpts',
        async (id, answer, output, location) => {
            fs.writeFileSync(expected, answer);
            fs.writeFileSync(actual, output);
            const result = await judge(id);
            expect(result).toMatchObject({
                pass: false,
                verdict: 'WA',
                message: 'WA',
                location,
            });
            expect(JSON.stringify(result)).not.toContain('private');
            expect(JSON.stringify(result).length).toBeLessThan(160);
        },
    );

    nativeTest(
        'original parsing and early WA remain authoritative',
        async () => {
            fs.writeFileSync(expected, '1 invalid');
            fs.writeFileSync(actual, '2');
            expect(await judge('ncmp')).toMatchObject({
                verdict: 'WA',
                location: '第 1 项不同',
            });
            fs.writeFileSync(expected, 'bad');
            fs.writeFileSync(actual, '1');
            expect(await judge('ncmp')).toMatchObject({
                verdict: 'ERR',
                message: 'ERR',
            });
            fs.writeFileSync(expected, '1');
            fs.writeFileSync(actual, '+1');
            expect(await judge('ncmp')).toMatchObject({ verdict: 'WA' });
        },
    );

    nativeTest.each([
        ['rcmp4', 1e-4],
        ['rcmp6', 1e-6],
        ['rcmp9', 1e-9],
    ] as const)(
        '%s retains its original floating comparison boundaries',
        async (id, epsilon) => {
            fs.writeFileSync(expected, '1 -100 0');
            fs.writeFileSync(
                actual,
                `${1 + epsilon / 2} ${-100 * (1 + epsilon / 2)} ${epsilon / 2}`,
            );
            expect(await judge(id)).toMatchObject({ verdict: 'AC' });
            fs.writeFileSync(actual, `1 ${-100 * (1 + epsilon * 2)} 0`);
            expect(await judge(id)).toMatchObject({
                verdict: 'WA',
                location: '第 2 项不同',
            });
        },
    );

    nativeTest(
        'a large native comparison returns only a verdict without Node reading data bodies',
        async () => {
            const contents = '1 2\n'.repeat(1400000);
            fs.writeFileSync(expected, contents);
            fs.writeFileSync(actual, contents);
            const read = jest.spyOn(fs, 'readFileSync');
            const stream = jest.spyOn(fs, 'createReadStream');
            try {
                expect(await judge('wcmp')).toMatchObject({
                    verdict: 'AC',
                    message: 'AC',
                });
                expect(read).not.toHaveBeenCalled();
                expect(stream).not.toHaveBeenCalled();
            } finally {
                read.mockRestore();
                stream.mockRestore();
            }
        },
        15000,
    );

    nativeTest(
        'original sequence lengths provide a short missing or extra item position',
        async () => {
            fs.writeFileSync(expected, '1 2');
            fs.writeFileSync(actual, '1');
            expect(await judge('ncmp')).toMatchObject({
                verdict: 'WA',
                location: '实际输出缺少第 2 项',
            });
            fs.writeFileSync(expected, '1');
            fs.writeFileSync(actual, '1 2');
            expect(await judge('ncmp')).toMatchObject({
                verdict: 'WA',
                location: '实际输出多出第 2 项',
            });
        },
    );

    nativeTest(
        'cancelling native checking releases every borrowed file handle',
        async () => {
            fs.writeFileSync(expected, '1 '.repeat(2000000));
            fs.writeFileSync(actual, '1 '.repeat(2000000));
            const run = new LocalRun('native-checker');
            const pending = runNativeFileChecker(
                'wcmp',
                { file: expected },
                { file: actual },
                run,
                { input: { file: input } },
            );
            setTimeout(() => run.interruptCurrent(), 10);
            expect(await pending).toMatchObject({ cancelled: true });
            fs.unlinkSync(expected);
            fs.unlinkSync(actual);
            fs.unlinkSync(input);
        },
        10000,
    );
});
