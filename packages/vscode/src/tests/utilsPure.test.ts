globalThis.logger = { ...console };
import {
    atCoderNameFromUrl,
    applyProblemIndexCase,
    formatLeadingProblemIndex,
    codeforcesNameFromUrl,
    resolveLanguageCreationOptions,
    reorderById,
    serializeForInlineScript,
    words_in_text,
    toPascalCase,
} from '../utilsPure';

test('reorders testcases before or after the drop target', () => {
    const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(reorderById(items, 1, 3, true).map((item) => item.id)).toEqual([
        2, 3, 1,
    ]);
    expect(reorderById(items, 3, 1, false).map((item) => item.id)).toEqual([
        3, 1, 2,
    ]);
});

describe('OJ filename levels', () => {
    test('extracts Codeforces short and ultra-short names', () => {
        const url = 'https://codeforces.com/problemset/problem/2248/A';
        expect(codeforcesNameFromUrl(url, 'short')).toBe('2248A');
        expect(codeforcesNameFromUrl(url, 'ultraShort')).toBe('A');
    });

    test('extracts AtCoder short and ultra-short names', () => {
        const url = 'https://atcoder.jp/contests/abc311/tasks/abc311_a';
        expect(atCoderNameFromUrl(url, 'short')).toBe('abc311a');
        expect(atCoderNameFromUrl(url, 'ultraShort')).toBe('a');
    });

    test('applies the selected case only to the problem index', () => {
        const codeforces = 'https://codeforces.com/problemset/problem/2248/A1';
        const atcoder = 'https://atcoder.jp/contests/abc311/tasks/abc311_a';
        expect(codeforcesNameFromUrl(codeforces, 'short', 'lower')).toBe(
            '2248a1',
        );
        expect(codeforcesNameFromUrl(codeforces, 'ultraShort', 'lower')).toBe(
            'a1',
        );
        expect(atCoderNameFromUrl(atcoder, 'short', 'upper')).toBe('abc311A');
        expect(atCoderNameFromUrl(atcoder, 'ultraShort', 'upper')).toBe('A');
        expect(applyProblemIndexCase('Bc2', 'upper')).toBe('BC2');
        expect(applyProblemIndexCase('Bc2', 'preserve')).toBe('Bc2');
        expect(formatLeadingProblemIndex(['A', 'Title'], 'a', 'lower')).toEqual(
            {
                words: ['a', 'Title'],
                formattedIndex: 'a',
            },
        );
        expect(formatLeadingProblemIndex(['Title'], 'A', 'upper')).toEqual({
            words: ['Title'],
        });
    });
});

describe('language creation options', () => {
    const supported = new Set(['cpp', 'python', 'rust']);

    test('automatically selects one configured language', () => {
        expect(
            resolveLanguageCreationOptions(
                ['cpp'],
                ['cpp', 'python'],
                supported,
            ),
        ).toEqual({ automatic: 'cpp', choices: ['cpp'] });
    });

    test('offers only the configured languages when multiple are selected', () => {
        expect(
            resolveLanguageCreationOptions(
                ['rust', 'cpp'],
                ['python'],
                supported,
            ),
        ).toEqual({ choices: ['rust', 'cpp'] });
    });

    test('falls back to supported menu choices when none are selected', () => {
        expect(
            resolveLanguageCreationOptions(
                [],
                ['cpp', 'unknown', 'python'],
                supported,
            ),
        ).toEqual({ choices: ['cpp', 'python'] });
    });
});

describe('problem name parser', () => {
    test('mix of latin, non latin and numbers', () => {
        const output = ['apple', '12345', 'mango', 'India', 'こんにちは', '7'];
        const input = 'apple 12345 mango India こんにちは 7';
        expect(words_in_text(input, '[\\p{L}]+|[0-9]+')).toEqual(output);
    });

    test('just a number', () => {
        const output = ['23'];
        const input = '23';
        expect(words_in_text(input, '[\\p{L}]+|[0-9]+')).toEqual(output);
    });

    test('just a word', () => {
        const output = ['grapes'];
        const input = 'grapes';
        expect(words_in_text(input, '[\\p{L}]+|[0-9]+')).toEqual(output);
    });

    test('word and number', () => {
        const output = ['grapes', '1'];
        const input = 'grapes1';
        expect(words_in_text(input, '[\\p{L}]+|[0-9]+')).toEqual(output);
    });

    test('mix of latin, non latin, numbers, and apostrophes', () => {
        const output = [
            "apple's",
            '12345',
            "mango's",
            "India's",
            "こん'に'ち'は",
            '7',
        ];
        const input = "apple's 12345 mango's India's こん'に'ち'は 7";
        expect(words_in_text(input, "[\\p{L}']+|[0-9']+")).toEqual(output);
    });

    test('number and apostrophe', () => {
        const output = ["2'3"];
        const input = "2'3";
        expect(words_in_text(input, "[\\p{L}']+|[0-9']+")).toEqual(output);
    });

    test('word and apostrophe', () => {
        const output = ["grape's"];
        const input = "grape's";
        expect(words_in_text(input, "[\\p{L}']+|[0-9']+")).toEqual(output);
    });

    test('word and number and apostrophes', () => {
        const output = ["grape's", "1's"];
        const input = "grape's 1's";
        expect(words_in_text(input, "[\\p{L}0-9']+")).toEqual(output);
    });
});

describe('toPascalCase', () => {
    test('converts underscore-separated words to PascalCase', () => {
        expect(toPascalCase('two_sum')).toBe('TwoSum');
    });

    test('handles multiple words', () => {
        expect(toPascalCase('hello_world_test')).toBe('HelloWorldTest');
    });

    test('handles single word', () => {
        expect(toPascalCase('hello')).toBe('Hello');
    });

    test('handles mixed case input', () => {
        expect(toPascalCase('HELLO_WORLD')).toBe('HelloWorld');
    });

    test('preserves numbers as-is', () => {
        expect(toPascalCase('problem_123_test')).toBe('Problem123Test');
    });

    test('prefixes with Problem when result starts with number', () => {
        expect(toPascalCase('123_456')).toBe('Problem123456');
    });

    test('prefixes single number with Problem', () => {
        expect(toPascalCase('123')).toBe('Problem123');
    });

    test('prefixes when starts with number followed by words', () => {
        expect(toPascalCase('123_hello_world')).toBe('Problem123HelloWorld');
    });

    test('handles empty string', () => {
        expect(toPascalCase('')).toBe('');
    });

    test('handles consecutive underscores', () => {
        expect(toPascalCase('hello__world')).toBe('HelloWorld');
    });

    test('handles real problem names', () => {
        expect(toPascalCase('A_Watermelon')).toBe('AWatermelon');
        expect(toPascalCase('Two_Sum')).toBe('TwoSum');
        expect(toPascalCase('Binary_Search_Tree')).toBe('BinarySearchTree');
    });
});

describe('serializeForInlineScript', () => {
    test('preserves Windows paths without creating escape sequences', () => {
        const pythonCommand =
            'C:\\Users\\ExampleUser\\AppData\\Roaming\\uv\\python\\cpython-xxx\\python.exe';
        const serialized = serializeForInlineScript(pythonCommand);

        expect(serialized).toContain('C:\\\\Users\\\\ExampleUser');
        expect(serialized).toContain(
            'Roaming\\\\uv\\\\python\\\\cpython-xxx\\\\python.exe',
        );
        expect(JSON.parse(serialized)).toBe(pythonCommand);
    });

    test('escapes characters that can terminate or alter an inline script', () => {
        const value = "'</script><script>alert(1)</script>\n\u2028\u2029&";
        const serialized = serializeForInlineScript({ value });

        expect(serialized).not.toMatch(/[<>&\u2028\u2029]/u);
        expect(JSON.parse(serialized)).toEqual({ value });
    });
});
