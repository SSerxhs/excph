import { checkShortcutConflicts } from '../shortcutRules';

const key = 'ctrl+shift+alt+meta+[KeyY]';
const defaults = [
    { key: 'ctrl+shift+alt+cmd+y', command: 'cph.dispatchShortcut', args: key },
    { key: 'escape', command: 'agentsVoice.disconnect', when: 'voiceContext || '.repeat(1600) + 'voiceActive' },
];

test('long native conditions do not block saving while actual conflicts remain visible', () => {
    expect(checkShortcutConflicts(JSON.stringify(defaults), [], 'cph.runTestCases', key, [])).toEqual([]);
    expect(checkShortcutConflicts(JSON.stringify([
        ...defaults, { key: 'ctrl+shift+alt+cmd+y', command: 'other.action', when: defaults[1].when },
    ]), [], 'cph.runTestCases', key, [])).toEqual([
        expect.objectContaining({ command: 'other.action', key: 'ctrl+shift+alt+cmd+y' }),
    ]);
});

test('malformed native conditions still fail rather than suppressing conflicts', () => {
    expect(() => checkShortcutConflicts(JSON.stringify([
        ...defaults, { key: 'ctrl+q', command: 'other.action', when: 42 },
    ]), [], 'cph.runTestCases', key, [])).toThrow('无法识别的规则');
});

test('each run profile checks both other actions and its own exposed binding is excluded', () => {
    const text = JSON.stringify(defaults);
    expect(checkShortcutConflicts(text, [{ command: 'cph.runAction2', key: 'ctrl+shift+alt+cmd+y' }],
        'cph.runTestCases2', key, [])).toEqual([]);
    for (const command of ['cph.runTestCases', 'cph.submitSolution']) {
        expect(checkShortcutConflicts(text, [], 'cph.runTestCases2', key, [{ command, key }])).toEqual([
            expect.objectContaining({ command: command === 'cph.runTestCases' ? 'cph.runAction' : 'cph.submitAction' }),
        ]);
    }
    expect(checkShortcutConflicts(text, [], 'cph.runTestCases', key,
        [{ command: 'cph.runTestCases2', key }])).toEqual([expect.objectContaining({ command: 'cph.runAction2' })]);
});
