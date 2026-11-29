import { enabledLanguagesFirst } from '../languageSettingsOrder';

test('enabled default languages are shown first with stable relative order', () => {
    const languages = [
        { id: 'cpp', enabled: false },
        { id: 'python', enabled: true },
        { id: 'rust', enabled: false },
        { id: 'java', enabled: true },
    ];

    expect(enabledLanguagesFirst(languages).map(({ id }) => id)).toEqual([
        'python',
        'java',
        'cpp',
        'rust',
    ]);
    expect(languages.map(({ id }) => id)).toEqual([
        'cpp',
        'python',
        'rust',
        'java',
    ]);
});
