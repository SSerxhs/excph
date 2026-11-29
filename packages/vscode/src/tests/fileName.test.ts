import {
    composeFileName,
    fileNameComponents,
    fileNameSite,
    legacyFileNameComposition,
} from '../fileName';

const regex = '[\\p{L}]+|[0-9]+';
const problem = {
    name: 'A. Watermelon - Easy',
    url: 'https://codeforces.com/problemset/problem/4/A',
};

test('filename components are independent of the imported title prefix', () => {
    const original = { ...problem };
    const components = fileNameComponents(problem);
    for (const [parts, expected] of [
        ['title', 'Watermelon_Easy.cpp'],
        ['index', 'A.cpp'],
        ['contest', '4.cpp'],
        ['contest-index', '4A.cpp'],
        ['index-title', 'A_Watermelon_Easy.cpp'],
        ['contest-title', '4_Watermelon_Easy.cpp'],
        ['contest-index-title', '4A_Watermelon_Easy.cpp'],
    ]) {
        expect(composeFileName(components, parts, 'preserve', regex)).toBe(expected);
    }
    expect(problem).toEqual(original);
});

test('index case and title regex each affect only their own component', () => {
    const components = { contest: 'abc311', index: 'a', title: 'MixedCase 123' };
    expect(composeFileName(components, 'contest-index-title', 'upper', '[A-Za-z]+'))
        .toBe('abc311A_MixedCase.cpp');
    expect(composeFileName(components, 'title', 'upper', regex))
        .toBe('MixedCase_123.cpp');
    expect(composeFileName(components, 'contest-index', 'upper', '[0-9]+'))
        .toBe('abc311A.cpp');
});

test('extracts site IDs, including AtCoder task prefixes and legacy CF URLs', () => {
    expect(fileNameComponents({ name: 'A - Name', url: 'https://atcoder.jp/contests/abc311/tasks/abc311_a' }))
        .toEqual({ contest: 'abc311', index: 'a', title: 'Name' });
    expect(fileNameComponents({ name: 'P1000 超级玛丽游戏', url: 'https://www.luogu.com.cn/problem/P1000' }))
        .toEqual({ contest: undefined, index: 'P1000', title: '超级玛丽游戏' });
    const legacy = { name: 'Title', url: 'https://codeforces.com/problemsets/acmsguru/problem/99999/100' };
    expect(fileNameSite(legacy)).toBe('codeforces');
    expect(composeFileName(fileNameComponents(legacy), 'contest-index', 'preserve', regex))
        .toBe('99999100.cpp');
});

test('missing IDs cannot generate an empty filename and Java names keep the chosen index case', () => {
    expect(composeFileName({ title: 'Standalone' }, 'index', 'lower', regex))
        .toBe('Standalone.cpp');
    expect(composeFileName({ title: '..' }, 'title', 'preserve', '.*'))
        .toBe('problem.cpp');
    expect(composeFileName(fileNameComponents(problem), 'contest-index-title', 'lower', regex, 'java'))
        .toBe('Problem4aWatermelonEasy.java');
});

test('legacy choices migrate without the old include-index flag overriding short names', () => {
    expect(legacyFileNameComposition('codeforces', 'short', false)).toBe('contest-index');
    expect(legacyFileNameComposition('codeforces', 'ultraShort', true)).toBe('index');
    expect(legacyFileNameComposition('atcoder', 'long', true)).toBe('index-title');
    expect(legacyFileNameComposition('luogu', true, false)).toBe('index');
    expect(legacyFileNameComposition('luogu', false, true)).toBe('index-title');
    expect(legacyFileNameComposition('other', undefined, false)).toBe('title');
});
