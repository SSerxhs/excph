import { compareOutput } from '../utils/outputComparison';
import { runBuiltinChecker, BuiltinCheckerId } from '../builtinCheckers';

describe('Bounded cmp-aware output highlights', () => {
    test.each([
        ['wcmp', '1 2', '1  3', ['2'], ['3']],
        ['ncmp', '01 2', '1 3', ['2'], ['3']],
        ['nyesno', 'yes NO', 'YES YES', ['NO'], ['YES']],
        ['rcmp4', '1.0000 2', '1.00001 3 ignored', ['2', ''], ['3', 'ignored']],
        ['lcmp', 'a   b\r\nc', 'a b\r\nx', ['c'], ['x']],
        ['trimcmp', 'a  b  \r\n', 'a b\r\n', ['a  b'], ['a b']],
    ] as const)(
        '%s marks only cmp-relevant original ranges',
        (id, expected, actual, left, right) => {
            expect(runBuiltinChecker(id, expected, actual).pass).toBe(false);
            const diff = compareOutput(id, expected, actual);
            expect(
                diff.expected.map((range) =>
                    expected.slice(range.start, range.end),
                ),
            ).toEqual(left);
            expect(
                diff.actual.map((range) =>
                    actual.slice(range.start, range.end),
                ),
            ).toEqual(right);
            expect(diff.truncated).toBe(false);
        },
    );

    test.each([
        ['wcmp', 'a b\nc', 'a\nb   c'],
        ['lcmp', 'a b\nc', 'a  b\r\n c \n'],
        ['trimcmp', 'a \r\nb\t\n', 'a\nb\n\n'],
        ['ncmp', '+01 -0', '1 0'],
        ['nyesno', 'yes NO', 'YES no'],
        ['rcmp6', '1', '1.0000001'],
    ] as const)(
        '%s does not paint tolerated differences',
        (id, expected, actual) => {
            expect(runBuiltinChecker(id, expected, actual).pass).toBe(true);
            expect(compareOutput(id, expected, actual)).toMatchObject({
                expected: [],
                actual: [],
            });
        },
    );

    test('missing output and blank-line differences remain visible', () => {
        const diff = compareOutput('wcmp', '1 2', '1');
        expect(diff.expected).toEqual([{ start: 2, end: 3 }]);
        expect(diff.actual).toEqual([{ start: 1, end: 1 }]);
        const blank = compareOutput('trimcmp', 'a\n\nb', 'a\nb');
        expect(blank.expected).toContainEqual({ start: 2, end: 3 });
    });

    test('lcmp locates missing tokens on their own line, not at the end of the output', () => {
        const extra = compareOutput('lcmp', 'a\nlast', 'a b\nlast');
        expect(extra.expected).toEqual([{ start: 1, end: 1 }]);
        expect(extra.actual).toEqual([{ start: 2, end: 3 }]);
        const missing = compareOutput('lcmp', 'a b\nlast', 'a\nlast');
        expect(missing.expected).toEqual([{ start: 2, end: 3 }]);
        expect(missing.actual).toEqual([{ start: 1, end: 1 }]);
    });

    test('large output and many errors have explicit bounds', () => {
        const large = compareOutput('wcmp', 'x'.repeat(200001), 'wrong');
        expect(large).toMatchObject({
            truncated: true,
            expected: [],
            actual: [],
        });
        const many = compareOutput(
            'wcmp',
            'x '.repeat(10000),
            'y '.repeat(10000),
        );
        expect(many.truncated).toBe(true);
        expect(many.expected.length + many.actual.length).toBeLessThanOrEqual(
            1000,
        );
    });

    test('a long shared prefix no longer allocates a quadratic LCS matrix', () => {
        const prefix = Array.from({ length: 10000 }, (_, index) => index).join(
            ' ',
        );
        const diff = compareOutput('wcmp', prefix + ' left', prefix + ' right');
        expect(diff.expected).toHaveLength(1);
        expect(diff.actual).toHaveLength(1);
        expect(diff.truncated).toBe(false);
    });

    test('line/token invalid values follow the checker rather than raw equality', () => {
        for (const id of ['ncmp', 'nyesno', 'rcmp9'] as BuiltinCheckerId[]) {
            const diff = compareOutput(id, 'invalid', 'invalid');
            expect(diff.expected).toHaveLength(1);
            expect(diff.actual).toHaveLength(1);
        }
    });
});
