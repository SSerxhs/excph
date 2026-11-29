import { configureShortcuts, validateShortcut } from '../shortcuts';

jest.mock(
    'vscode',
    () => ({
        commands: { executeCommand: jest.fn().mockResolvedValue(undefined) },
    }),
    { virtual: true },
);

describe('Shortcut configuration', () => {
    test('opens the exCPH page through its callback', () => {
        const show = jest.fn();
        configureShortcuts(show, 'cph.runTestCases');
        expect(show).toHaveBeenCalledTimes(1);
    });

    test('normalizes modifier order and the Enter alias', () => {
        expect(validateShortcut('alt+ctrl+[KeyB]')).toBe('ctrl+alt+[KeyB]');
        expect(validateShortcut('ctrl+[NumpadEnter]')).toBe('ctrl+[Enter]');
    });

    test('rejects text-only keys, repeated modifiers and chords', () => {
        for (const key of ['[KeyA]', 'shift+[Digit1]', 'ctrl+ctrl+[KeyA]', 'ctrl+[KeyA] ctrl+[KeyB]'])
            expect(() => validateShortcut(key)).toThrow();
    });
});
