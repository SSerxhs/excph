import { testlibDoubleCompare } from './utils/testlibDoubleCompare';

export const BUILTIN_CHECKER_IDS = [
    'trimcmp',
    'lcmp',
    'wcmp',
    'ncmp',
    'nyesno',
    'rcmp4',
    'rcmp6',
    'rcmp9',
] as const;

export type BuiltinCheckerId = (typeof BUILTIN_CHECKER_IDS)[number];

export type BuiltinCheckerResult = {
    pass: boolean;
    verdict: 'AC' | 'WA' | 'ERR';
    message: string;
    /** Bounded location label; does not include expected/actual excerpts. */
    location?: string;
};

type ComparisonResult = Omit<BuiltinCheckerResult, 'verdict'> & {
    invalidExpected?: boolean;
};

const PREFIX = 'builtin:';
const INT64_POSITIVE_LIMIT = '9223372036854775807';
const INT64_NEGATIVE_LIMIT = '9223372036854775808';
const INTEGER_PATTERN = /^[+-]?\d+$/;
const REAL_PATTERN = /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:[eE][+-]?\d+)?$/;

const tokens = (value: string): string[] => {
    const trimmed = value.trim();
    return trimmed ? trimmed.split(/\s+/) : [];
};

export const builtinCheckerPath = (id: BuiltinCheckerId): string =>
    `${PREFIX}${id}`;

export const builtinCheckerIdFromPath = (
    value: string | undefined,
): BuiltinCheckerId | undefined => {
    if (!value?.trim()) return 'trimcmp';
    if (!value?.startsWith(PREFIX)) return undefined;
    const id = value.slice(PREFIX.length);
    return BUILTIN_CHECKER_IDS.find((candidate) => candidate === id);
};

const compareLengths = (
    expected: string[],
    actual: string[],
): ComparisonResult | undefined => {
    if (expected.length === actual.length) return undefined;
    return {
        pass: false,
        message: `项数不同：预期 ${expected.length} 项，实际 ${actual.length} 项。`,
    };
};

const parseInt64 = (value: string): string | undefined => {
    if (!INTEGER_PATTERN.test(value)) return undefined;
    const negative = value.startsWith('-');
    const unsigned = value.replace(/^[+-]/, '').replace(/^0+(?=\d)/, '');
    const limit = negative ? INT64_NEGATIVE_LIMIT : INT64_POSITIVE_LIMIT;
    if (
        unsigned.length > limit.length ||
        (unsigned.length === limit.length && unsigned > limit)
    )
        return undefined;
    return unsigned === '0' ? '0' : `${negative ? '-' : ''}${unsigned}`;
};

const compareLines = (
    expectedOutput: string,
    actualOutput: string,
): ComparisonResult => {
    const lines = (value: string): string[][] => {
        const normalized = value.replace(/\r\n?/g, '\n');
        const result = normalized.split('\n').map(tokens);
        while (result.length > 0 && result[result.length - 1].length === 0) {
            result.pop();
        }
        return result;
    };

    const expected = lines(expectedOutput);
    const actual = lines(actualOutput);
    if (expected.length !== actual.length) {
        return {
            pass: false,
            message: `行数不同：预期 ${expected.length} 行，实际 ${actual.length} 行。`,
        };
    }
    for (let index = 0; index < expected.length; index += 1) {
        if (
            expected[index].length !== actual[index].length ||
            expected[index].some(
                (token, tokenIndex) => token !== actual[index][tokenIndex],
            )
        ) {
            return {
                pass: false,
                message: `第 ${index + 1} 行不同。`,
            };
        }
    }
    return {
        pass: true,
        message: `${expected.length} 行逐项一致。`,
    };
};

const compareTokens = (
    expectedOutput: string,
    actualOutput: string,
): ComparisonResult => {
    const expected = tokens(expectedOutput);
    const actual = tokens(actualOutput);
    const lengthError = compareLengths(expected, actual);
    if (lengthError) return lengthError;
    for (let index = 0; index < expected.length; index += 1) {
        if (expected[index] !== actual[index]) {
            return {
                pass: false,
                message: `第 ${index + 1} 项不同：预期 ${
                    expected[index]
                }，实际 ${actual[index]}。`,
            };
        }
    }
    return {
        pass: true,
        message: `${expected.length} 项一致。`,
    };
};

const compareTrimmedLines = (
    expectedOutput: string,
    actualOutput: string,
): ComparisonResult => {
    const lines = (value: string): string[] => {
        const result = value
            .replace(/\r\n?/g, '\n')
            .split('\n')
            .map((line) => line.replace(/[ \t]+$/g, ''));
        while (result.length > 0 && result[result.length - 1].length === 0) {
            result.pop();
        }
        return result;
    };
    const expected = lines(expectedOutput);
    const actual = lines(actualOutput);
    if (expected.length !== actual.length) {
        return {
            pass: false,
            message: `行数不同：预期 ${expected.length} 行，实际 ${actual.length} 行。`,
        };
    }
    const differentLine = expected.findIndex(
        (line, index) => line !== actual[index],
    );
    if (differentLine >= 0) {
        return {
            pass: false,
            message: `第 ${differentLine + 1} 行不同。`,
        };
    }
    return {
        pass: true,
        message: `忽略行末空白后，${expected.length} 行一致。`,
    };
};

const compareIntegers = (
    expectedOutput: string,
    actualOutput: string,
): ComparisonResult => {
    const expected = tokens(expectedOutput);
    const expectedValues = expected.map(parseInt64);
    const invalidIndex = expectedValues.findIndex(
        (value) => value === undefined,
    );
    if (invalidIndex >= 0)
        return {
            pass: false,
            invalidExpected: true,
            message: `预期输出的第 ${
                invalidIndex + 1
            } 项不是有符号 64 位整数。`,
        };
    const actual = tokens(actualOutput);
    const lengthError = compareLengths(expected, actual);
    if (lengthError) return lengthError;
    for (let index = 0; index < expected.length; index += 1) {
        const expectedValue = expectedValues[index];
        const actualValue = parseInt64(actual[index]);

        if (actualValue === undefined)
            return {
                pass: false,
                message: `实际输出的第 ${index + 1} 项不是有符号 64 位整数。`,
            };
        if (expectedValue !== actualValue)
            return {
                pass: false,
                message: `第 ${index + 1} 个整数不同：预期 ${
                    expected[index]
                }，实际 ${actual[index]}。`,
            };
    }
    return {
        pass: true,
        message: `${expected.length} 个整数一致。`,
    };
};

const compareYesNo = (
    expectedOutput: string,
    actualOutput: string,
): ComparisonResult => {
    const expected = tokens(expectedOutput).map((value) => value.toUpperCase());
    const invalidIndex = expected.findIndex(
        (value) => value !== 'YES' && value !== 'NO',
    );
    if (invalidIndex >= 0)
        return {
            pass: false,
            invalidExpected: true,
            message: `预期输出的第 ${
                invalidIndex + 1
            } 项既不是 YES，也不是 NO。`,
        };
    const actual = tokens(actualOutput).map((value) => value.toUpperCase());
    const lengthError = compareLengths(expected, actual);
    if (lengthError) return lengthError;
    for (let index = 0; index < expected.length; index += 1) {
        if (actual[index] !== 'YES' && actual[index] !== 'NO')
            return {
                pass: false,
                message: `实际输出的第 ${index + 1} 项既不是 YES，也不是 NO。`,
            };
        if (expected[index] !== actual[index])
            return {
                pass: false,
                message: `第 ${index + 1} 个 YES/NO 不同：预期 ${
                    expected[index]
                }，实际 ${actual[index]}。`,
            };
    }
    return {
        pass: true,
        message: `${expected.length} 个 YES/NO 一致。`,
    };
};

const parseReal = (value: string): number | undefined => {
    if (!REAL_PATTERN.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
};

const compareReals = (
    expectedOutput: string,
    actualOutput: string,
    epsilon: number,
): ComparisonResult => {
    const expected = tokens(expectedOutput);
    const expectedValues = expected.map(parseReal);
    const invalidIndex = expectedValues.findIndex(
        (value) => value === undefined,
    );
    if (invalidIndex >= 0)
        return {
            pass: false,
            invalidExpected: true,
            message: `预期输出的第 ${invalidIndex + 1} 项不是有限实数。`,
        };
    const actual = tokens(actualOutput);
    const lengthError = compareLengths(expected, actual);
    if (lengthError) return lengthError;
    for (let index = 0; index < expected.length; index += 1) {
        const expectedValue = expectedValues[index]!;
        const actualValue = parseReal(actual[index]);
        if (actualValue === undefined)
            return {
                pass: false,
                message: `实际输出的第 ${index + 1} 项不是有限实数。`,
            };
        const difference = Math.abs(expectedValue - actualValue);
        if (!testlibDoubleCompare(expectedValue, actualValue, epsilon)) {
            return {
                pass: false,
                message: `第 ${index + 1} 个实数不同：预期 ${
                    expected[index]
                }，实际 ${actual[index]}，绝对误差 ${difference}。`,
            };
        }
    }
    return {
        pass: true,
        message: `${expected.length} 个实数在误差 ${epsilon} 内一致。`,
    };
};

const compareBuiltin = (
    id: BuiltinCheckerId,
    expectedOutput: string,
    actualOutput: string,
): ComparisonResult => {
    switch (id) {
        case 'lcmp':
            return compareLines(expectedOutput, actualOutput);
        case 'wcmp':
            return compareTokens(expectedOutput, actualOutput);
        case 'trimcmp':
            return compareTrimmedLines(expectedOutput, actualOutput);
        case 'ncmp':
            return compareIntegers(expectedOutput, actualOutput);
        case 'nyesno':
            return compareYesNo(expectedOutput, actualOutput);
        case 'rcmp4':
            return compareReals(expectedOutput, actualOutput, 1e-4);
        case 'rcmp6':
            return compareReals(expectedOutput, actualOutput, 1e-6);
        case 'rcmp9':
            return compareReals(expectedOutput, actualOutput, 1e-9);
    }
};

export const runBuiltinChecker = (
    id: BuiltinCheckerId,
    expectedOutput: string,
    actualOutput: string,
): BuiltinCheckerResult => {
    const compared = compareBuiltin(id, expectedOutput, actualOutput);
    return {
        pass: compared.pass,
        verdict: compared.invalidExpected ? 'ERR' : compared.pass ? 'AC' : 'WA',
        message: compared.message,
    };
};
