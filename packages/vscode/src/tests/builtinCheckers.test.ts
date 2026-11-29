import {
    builtinCheckerIdFromPath,
    builtinCheckerPath,
    runBuiltinChecker,
} from '../builtinCheckers';

describe('Built-in checkers', () => {
    test('lcmp compares token sequences while preserving line boundaries', () => {
        expect(runBuiltinChecker('lcmp', 'a   b\nc', 'a b\n c ').pass).toBe(
            true,
        );
        expect(runBuiltinChecker('lcmp', 'a b\nc', 'a\nb c').pass).toBe(false);
        expect(runBuiltinChecker('lcmp', 'a\n', 'a\n\n').pass).toBe(true);
    });

    test('wcmp compares tokens without preserving whitespace layout', () => {
        expect(runBuiltinChecker('wcmp', 'a b\nc', 'a\nb   c').pass).toBe(true);
        expect(runBuiltinChecker('wcmp', 'a b', 'ab').pass).toBe(false);
        expect(runBuiltinChecker('wcmp', 'a b', 'a c').pass).toBe(false);
    });

    test('trimcmp ignores only line endings and trailing blank lines', () => {
        expect(
            runBuiltinChecker('trimcmp', 'a  b  \n c\t\n', 'a  b\n c\n\n').pass,
        ).toBe(true);
        expect(runBuiltinChecker('trimcmp', 'a  b', 'a b').pass).toBe(false);
        expect(runBuiltinChecker('trimcmp', ' a', 'a').pass).toBe(false);
        expect(runBuiltinChecker('trimcmp', 'a\nb', 'a b').pass).toBe(false);
    });

    test('ncmp compares signed 64-bit integer sequences', () => {
        expect(runBuiltinChecker('ncmp', '1 -2\n3', '1 -2 3').pass).toBe(true);
        expect(runBuiltinChecker('ncmp', '1 2', '1 3').pass).toBe(false);
        expect(
            runBuiltinChecker(
                'ncmp',
                '9223372036854775807',
                '9223372036854775808',
            ).pass,
        ).toBe(false);
        expect(runBuiltinChecker('ncmp', '1 2', '1 2 3').pass).toBe(false);
    });

    test('nyesno compares multiple tokens case-insensitively', () => {
        expect(runBuiltinChecker('nyesno', 'YES no', 'yes NO').pass).toBe(true);
        expect(runBuiltinChecker('nyesno', 'YES', 'MAYBE').pass).toBe(false);
        expect(runBuiltinChecker('nyesno', 'YES NO', 'YES').pass).toBe(false);
    });

    test.each([
        ['rcmp4', 1e-4],
        ['rcmp6', 1e-6],
        ['rcmp9', 1e-9],
    ] as const)('%s uses absolute or relative error', (id, epsilon) => {
        expect(
            runBuiltinChecker(
                id,
                '0 1000000',
                `${epsilon} ${1000000 + epsilon * 500000}`,
            ).pass,
        ).toBe(true);
        expect(runBuiltinChecker(id, '0', String(epsilon * 1.01)).pass).toBe(
            false,
        );
        expect(runBuiltinChecker(id, '1', 'nan').pass).toBe(false);
    });

    test('built-in paths round-trip without accepting unknown values', () => {
        expect(builtinCheckerIdFromPath(builtinCheckerPath('rcmp6'))).toBe(
            'rcmp6',
        );
        expect(builtinCheckerIdFromPath('builtin:unknown')).toBeUndefined();
        expect(builtinCheckerIdFromPath('checker.py')).toBeUndefined();
        expect(builtinCheckerIdFromPath(undefined)).toBe('trimcmp');
    });

    test.each(['rcmp4', 'rcmp6', 'rcmp9'] as const)(
        '%s rejects surplus output, including nonnumeric and empty-reference cases',
        (id) => {
            for (const [expected, actual] of [
                ['1', '1 2'],
                ['1', '1 garbage'],
                ['', '123'],
                ['1 2', '1'],
            ]) {
                expect(runBuiltinChecker(id, expected, actual).verdict).toBe(
                    'WA',
                );
            }
            expect(runBuiltinChecker(id, '1', '1 \n\t').verdict).toBe('AC');
            expect(runBuiltinChecker(id, '', ' \n').verdict).toBe('AC');
        },
    );

    test.each([
        ['rcmp4', '10000', '10001.00005', 'WA'],
        ['rcmp6', '1000000', '1000001.0000005', 'WA'],
        ['rcmp9', '1', '1.000000001', 'AC'],
        ['rcmp9', '1', '1.000000001001', 'WA'],
        ['rcmp4', '-10000', '-10001', 'AC'],
        ['rcmp4', '-10000', '-10001.00005', 'WA'],
        ['rcmp6', '-1000000', '-1000001', 'AC'],
        ['rcmp6', '-1000000', '-1000001.0000005', 'WA'],
        ['rcmp9', '-1', '-1.000000001', 'AC'],
        ['rcmp9', '1.7e308', '-1.7e308', 'WA'],
    ] as const)(
        '%s follows testlib finite comparison for %s vs %s',
        (id, expected, actual, verdict) => {
            expect(runBuiltinChecker(id, expected, actual).verdict).toBe(
                verdict,
            );
        },
    );

    test.each([
        ['ncmp', '9223372036854775808'],
        ['ncmp', '1 invalid'],
        ['nyesno', 'YES MAYBE'],
        ['rcmp4', 'NaN'],
        ['rcmp6', '1 Infinity'],
        ['rcmp9', '1 1e999'],
    ] as const)(
        '%s reports invalid reference %s as ERR before output mismatches',
        (id, expected) => {
            for (const actual of ['', '0', '0 invalid']) {
                expect(runBuiltinChecker(id, expected, actual)).toMatchObject({
                    pass: false,
                    verdict: 'ERR',
                    message: expect.stringContaining('预期输出'),
                });
            }
        },
    );

    test.each([
        ['ncmp', '1', '9223372036854775808'],
        ['nyesno', 'YES', 'MAYBE'],
        ['rcmp4', '1', 'NaN'],
        ['rcmp6', '1', 'Infinity'],
        ['rcmp9', '1', '1e999'],
    ] as const)(
        '%s keeps invalid contestant data as WA',
        (id, expected, actual) => {
            expect(runBuiltinChecker(id, expected, actual).verdict).toBe('WA');
        },
    );
});
