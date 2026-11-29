import { getLanguage } from '../utils';

jest.mock(
    'vscode',
    () => ({
        window: { createOutputChannel: () => ({}) },
    }),
    { virtual: true },
);
jest.mock('../parser', () => ({}));
jest.mock('../preferences', () => {
    const result: Record<string, () => string | string[]> = {};
    for (const name of [
        'C',
        'Cpp',
        'Python',
        'Ruby',
        'Rust',
        'Java',
        'Js',
        'Go',
        'Haskell',
        'CSharp',
    ]) {
        result[`get${name}ArgsPref`] = () => ['-flag'];
        result[`get${name}Command`] = () => `compiler-${name}`;
    }
    return result;
});

describe('Local language detection', () => {
    test.each([
        ['main.cpp', 'cpp'],
        ['main.CPP', 'cpp'],
        ['main.cc', 'cpp'],
        ['main.cxx', 'cpp'],
        ['main.hs', 'hs'],
        ['main.HS', 'hs'],
        ['main.c', 'c'],
        ['main.py', 'python'],
        ['main.rb', 'ruby'],
        ['main.rs', 'rust'],
        ['Main.java', 'java'],
        ['main.js', 'js'],
        ['main.go', 'go'],
        ['Main.cs', 'csharp'],
    ])('%s maps to the canonical %s compiler family', (file, expected) => {
        expect(getLanguage(file).name).toBe(expected);
        expect(getLanguage(file).args).toEqual(['-flag']);
    });

    test('Haskell uses the Haskell profile without an Invalid State fallthrough', () => {
        expect(getLanguage('Main.hs')).toEqual({
            name: 'hs',
            args: ['-flag'],
            compiler: 'compiler-Haskell',
            skipCompile: false,
        });
    });

    test('unsupported files fail instead of selecting a guessed compiler', () => {
        expect(() => getLanguage('notes.txt')).toThrow('Invalid extension');
    });
});
