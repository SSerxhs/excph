import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import fs from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { BUILTIN_CHECKER_IDS, runBuiltinChecker } from '../builtinCheckers';
import { runBuiltinFileChecker } from '../utils/builtinFileChecker';
import { LocalRun } from '../localRunController';

// Exercise the streaming fallback even on hosts that ship the native checker.
jest.mock('../utils/nativeFileChecker', () => ({
    runNativeFileChecker: async () => undefined,
}));

describe('File checkers preserve the text checker verdicts', () => {
    let directory: string;
    let expectedPath: string;
    let actualPath: string;
    beforeEach(() => {
        directory = mkdtempSync(path.join(tmpdir(), 'excph-file-checker-'));
        expectedPath = path.join(directory, 'expected.out');
        actualPath = path.join(directory, 'actual.out');
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    const pairs: [string, string][] = [
        ['', ''],
        ['', '\n \t'],
        ['\n', ''],
        ['\n1', '1'],
        ['1\n\n2\n', '1\n2\n'],
        ['1 2\r\n', '1\t2\n'],
        ['1  2\n\n\t', '1  2'],
        [' 1\n', '1\n'],
        ['中文\r\n末尾\t\r\n', '中文\n末尾\n'],
        ['1\u00a02\u20283', '1 2 3'],
        ['\ufeff1\t2', '1 2'],
        ['0 +0 -0 000', '0 0 0 0'],
        [
            '9223372036854775807 -9223372036854775808',
            '+9223372036854775807 -9223372036854775808',
        ],
        ['9223372036854775808', '0'],
        ['-9223372036854775809', '0'],
        ['1 invalid', '2'],
        ['1 invalid', '2 3 4'],
        ['1 2', 'invalid'],
        ['yes NO YeS', 'YES no yes'],
        ['YES invalid', 'NO'],
        ['1.0001 -1e-9 .5 1.', '1.0002 -0.000000001 0.5 1'],
        ['1e309', '1'],
        ['NaN', 'NaN'],
        ['Infinity', '0'],
        ['1 2 3', '1 2'],
        ['1 2', '1 2 3'],
        ['1 2', '1 3'],
        ['1\r2\r\n3', '1\n2\n3\n\n'],
    ];

    test.each(BUILTIN_CHECKER_IDS)(
        '%s agrees with the existing implementation',
        async (id) => {
            for (const [expected, actual] of pairs) {
                writeFileSync(expectedPath, expected);
                writeFileSync(actualPath, actual);
                const oracle = runBuiltinChecker(id, expected, actual);
                const checked = await runBuiltinFileChecker(
                    id,
                    { file: expectedPath },
                    { file: actualPath },
                );
                expect([checked.pass, checked.verdict]).toEqual([
                    oracle.pass,
                    oracle.verdict,
                ]);
                expect(checked.message).toBe(checked.verdict);
            }
        },
        20000,
    );

    test('line endings, UTF-8 and tokens remain valid across reader chunks', async () => {
        const fixtures: [
            (typeof BUILTIN_CHECKER_IDS)[number],
            string,
            string,
        ][] = [
            [
                'trimcmp',
                `${'x'.repeat(65535)}\r\n中文\t\r\n`,
                `${'x'.repeat(65535)}\n中文\n`,
            ],
            ['lcmp', `${' '.repeat(65534)}1\t2\r\n`, '1 2\n'],
            [
                'wcmp',
                `${'中文'.repeat(12000)} 1\n`,
                `${'中文'.repeat(12000)}\t1`,
            ],
            ['ncmp', `+${'0'.repeat(70000)}1\n2`, '1 2'],
            ['rcmp9', `${'0'.repeat(70000)}1.5\n`, '1.5000000001'],
        ];
        for (const [id, expected, actual] of fixtures) {
            writeFileSync(expectedPath, expected);
            writeFileSync(actualPath, actual);
            const oracle = runBuiltinChecker(id, expected, actual);
            expect(
                await runBuiltinFileChecker(
                    id,
                    { file: expectedPath },
                    { file: actualPath },
                ),
            ).toMatchObject({ pass: oracle.pass, verdict: oracle.verdict });
        }
    });

    test('streaming fallback reports only the first differing line or token', async () => {
        writeFileSync(expectedPath, '1\r\n2\r\n3');
        writeFileSync(actualPath, '1\n9\n3');
        expect(
            await runBuiltinFileChecker(
                'trimcmp',
                { file: expectedPath },
                { file: actualPath },
            ),
        ).toMatchObject({
            verdict: 'WA',
            message: 'WA',
            location: '第 2 行不同',
        });
        expect(
            await runBuiltinFileChecker(
                'wcmp',
                { file: expectedPath },
                { file: actualPath },
            ),
        ).toMatchObject({
            verdict: 'WA',
            message: 'WA',
            location: '第 2 项不同',
        });
    });

    test('a cancelled checker does not open either file', async () => {
        const run = new LocalRun('cancelled-file-checker');
        run.cancel();
        expect(
            await runBuiltinFileChecker(
                'trimcmp',
                { file: expectedPath },
                { file: actualPath },
                run,
            ),
        ).toMatchObject({ cancelled: true });
    });

    test('a one-byte CRLF read preserves the following empty line', async () => {
        const realReadStream = fs.createReadStream;
        const shortReads = jest
            .spyOn(fs, 'createReadStream')
            .mockImplementation((file, options) =>
                realReadStream(file, {
                    ...(typeof options === 'object' ? options : {}),
                    highWaterMark: 1,
                }),
            );
        try {
            for (const id of ['trimcmp', 'lcmp'] as const) {
                for (const actual of ['1\n\n2', '1\n2']) {
                    const expected = '1\r\n\n2';
                    writeFileSync(expectedPath, expected);
                    writeFileSync(actualPath, actual);
                    const oracle = runBuiltinChecker(id, expected, actual);
                    expect(
                        await runBuiltinFileChecker(
                            id,
                            { file: expectedPath },
                            { file: actualPath },
                        ),
                    ).toMatchObject({
                        pass: oracle.pass,
                        verdict: oracle.verdict,
                    });
                }
            }
        } finally {
            shortReads.mockRestore();
        }
    });

    test('interrupting a large comparison closes both readers', async () => {
        writeFileSync(expectedPath, '1 2\n'.repeat(100000));
        writeFileSync(actualPath, '1 2\n'.repeat(100000));
        const run = new LocalRun('interrupted-file-checker');
        const pending = runBuiltinFileChecker(
            'wcmp',
            { file: expectedPath },
            { file: actualPath },
            run,
        );
        setTimeout(() => run.interruptCurrent(), 10);
        expect(await pending).toMatchObject({ cancelled: true });
        // Windows also rejects deleting files whose handles are still open.
        rmSync(expectedPath);
        rmSync(actualPath);
    });
});
