import { execFileSync } from 'child_process';
import { parseCommandArguments } from '../commandArguments';
import { getCppArgsPref, getPythonArgsPref } from '../preferences';
import { getLanguageProfiles, secondaryRunArgs } from '../languageSettingsStore';

jest.mock('vscode', () => ({}), { virtual: true });
jest.mock('../languageSettingsStore', () => ({
    ...jest.requireActual('../languageSettingsStore'),
    getLanguageProfiles: jest.fn(),
}));

test.each([
    ['', []],
    ['  -O2\t-std=c++20\n-pipe  ', ['-O2', '-std=c++20', '-pipe']],
    [String.raw`-I"C:\My SDK\include" -DLOCAL`, [String.raw`-IC:\My SDK\include`, '-DLOCAL']],
    [`-I'/opt/My SDK/include' -DNAME='"hello world"'`, ['-I/opt/My SDK/include', '-DNAME="hello world"']],
    ['one" two"three "" \'\' -DVALUE=""', ['one twothree', '', '', '-DVALUE=']],
    [String.raw`"\\server\共享目录\include"`, [String.raw`\\server\共享目录\include`]],
    [String.raw`"C:\SDK space\\"`, ['C:\\SDK space\\']],
    [String.raw`-DNAME=\"hello\"`, ['-DNAME="hello"']],
    [String.raw`dir\ with\ spaces C:\SDK\include`, ['dir with spaces', String.raw`C:\SDK\include`]],
    ['-I"C:\\O\'Brien SDK\\include"', ['-IC:\\O\'Brien SDK\\include']],
    [String.raw`'C:\My SDK\file'`, [String.raw`C:\My SDK\file`]],
    ['"$HOME" \'$(echo unexpected)\' `command` %PATH% *.cpp a;b |',
        ['$HOME', '$(echo unexpected)', '`command`', '%PATH%', '*.cpp', 'a;b', '|']],
])('parses argument field %s without losing grouping or literal paths', (value, expected) => {
    expect(parseCommandArguments(value as string)).toEqual(expected);
});

test.each(['-I"unfinished', "-DNAME='unfinished"])(
    'reports an unfinished quote in Chinese: %s', (value) => {
        expect(() => parseCommandArguments(value)).toThrow(/参数中的[单双]引号未闭合/);
    },
);

test('primary C++ and interpreter profiles use the same parser', () => {
    const profile = { enabled: true, template: '', command: 'unused', args: String.raw`-I"C:\My SDK\include" ""` };
    jest.mocked(getLanguageProfiles).mockReturnValue({ cpp: profile, python: profile });
    expect(getCppArgsPref()).toEqual([String.raw`-IC:\My SDK\include`, '']);
    expect(getPythonArgsPref()).toEqual(getCppArgsPref());
});

test('second defaults copy complete arguments and keep unfinished fields editable', () => {
    const cpp = '-std="c++23" -I"/My SDK/include" -g';
    const rust = '--edition="2024" -C debuginfo=2';
    expect(secondaryRunArgs('cpp', cpp)).toBe(cpp);
    expect(secondaryRunArgs('rust', rust)).toBe(rust);
    const args = ['-std=c++20', '-I/My SDK/include', '', '-DNAME="hello"'];
    expect(parseCommandArguments(secondaryRunArgs('cpp', args))).toEqual(args);
    expect(secondaryRunArgs('cpp', '-I"')).toBe('-I"');
});

test('the spawned program receives spaces, empty arguments, backslashes and metacharacters literally', () => {
    const args = parseCommandArguments(String.raw`-I"C:\My SDK\include" "\\server\共享目录" "" -DNAME=\"hello\" '$(not_a_command)' *.cpp a;b`);
    const stdout = execFileSync(process.execPath, [
        '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args,
    ], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    expect(JSON.parse(stdout)).toEqual(args);
});
