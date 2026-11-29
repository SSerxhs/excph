import {
    parseLocalTimeLimitSeconds,
    resolveLocalTimeLimit,
} from '../localTimeLimit';

test.each([
    ['5', 5000],
    ['1.5', 1500],
    ['0.75', 750],
    ['.75', 750],
    ['1.005', 1005],
    ['0.001', 100],
    ['0.0001', 100],
    ['0.05', 100],
    ['0.1', 100],
    ['0.1001', 101],
    ['2147483.647', 2147483647],
    ['2147483.648', undefined],
    ['', undefined],
    ['0', 100],
    ['-1', undefined],
    ['1e3', undefined],
    ['Infinity', undefined],
    ['abc', undefined],
])('decimal seconds %s become safe whole milliseconds', (text, expected) => {
    expect(parseLocalTimeLimitSeconds(text as string)).toBe(expected);
});

test.each([0, 1, 50, 99])('legacy duration %sms uses the 100ms minimum', (value) => {
    expect(resolveLocalTimeLimit(value, 3000)).toBe(100);
    expect(resolveLocalTimeLimit(undefined, value)).toBe(100);
});
