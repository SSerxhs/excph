import * as vscode from 'vscode';

export const LANGUAGE_SETTINGS_KEY = 'excph.languageSettings.v1';

export type StoredRunProfile = {
    id: number;
    name: string;
    command: string;
    args: string;
    outputArg?: string;
};

export type StoredLanguageProfile = {
    enabled: boolean;
    template: string;
    command: string;
    args: string;
    outputArg?: string;
    secondaryCommand?: string;
    secondaryArgs?: string;
    secondaryOutputArg?: string;
    runs?: StoredRunProfile[];
    nextRunId?: number;
};

/** Missing second-run settings start with the complete first-run settings. */
export const secondaryRunArgs = (_language: string, primaryArgs: string | readonly string[]): string =>
    typeof primaryArgs === 'string'
        ? primaryArgs
        : primaryArgs.map((argument) => JSON.stringify(argument)).join(' ');

const initializeSecondaryProfiles = (
    profiles: Record<string, StoredLanguageProfile>,
): Record<string, StoredLanguageProfile> => {
    for (const profile of Object.values(profiles)) {
        if (!profile.secondaryCommand?.trim()) profile.secondaryCommand = profile.command;
        profile.secondaryArgs ??= profile.args;
        if (profile.outputArg !== undefined)
            profile.secondaryOutputArg ??= profile.outputArg;
        if (!profile.runs?.length) {
            const legacy = vscode.workspace.getConfiguration('excph.run');
            const name = (key: string, fallback: string) => {
                const value = legacy.get<unknown>(key, fallback);
                return typeof value === 'string' && value.trim() ? value.trim() : fallback;
            };
            profile.runs = [{ id: 1, name: name('firstName', '运行'), command: profile.command, args: profile.args }];
            if (legacy.get<boolean>('secondEnabled', false) === true)
                profile.runs.push({ id: 2, name: name('secondName', '运行 2'),
                    command: profile.secondaryCommand, args: profile.secondaryArgs,
                    outputArg: profile.secondaryOutputArg });
        }
        profile.nextRunId = Math.max(profile.nextRunId ?? 1, ...profile.runs.map((run) => run.id + 1));
    }
    return profiles;
};

export const LANGUAGE_DEFAULTS: Record<string, StoredLanguageProfile> = {
    cpp: {
        enabled: true,
        template: '',
        command: 'g++',
        args: '',
        outputArg: '-o',
    },
    python: {
        enabled: false,
        template: '',
        command: 'python3',
        args: '',
    },
    rust: {
        enabled: false,
        template: '',
        command: 'rustc',
        args: '',
    },
    c: {
        enabled: false,
        template: '',
        command: 'gcc',
        args: '',
        outputArg: '-o',
    },
    js: {
        enabled: false,
        template: '',
        command: 'node',
        args: '',
    },
    java: {
        enabled: false,
        template: '',
        command: 'javac',
        args: '',
    },
    ruby: {
        enabled: false,
        template: '',
        command: 'ruby',
        args: '',
    },
    csharp: {
        enabled: false,
        template: '',
        command: 'dotnet',
        args: '',
    },
    go: {
        enabled: false,
        template: '',
        command: 'go',
        args: '',
    },
    haskell: {
        enabled: false,
        template: '',
        command: 'ghc',
        args: '',
    },
};

const cloneDefaults = (): Record<string, StoredLanguageProfile> => {
    const cloned: Record<string, StoredLanguageProfile> = {};
    for (const [language, profile] of Object.entries(LANGUAGE_DEFAULTS)) {
        cloned[language] = { ...profile, runs: profile.runs?.map((run) => ({ ...run })) };
    }
    return cloned;
};

const legacyTemplate = (
    value: unknown,
): { enabled: boolean; template: string } | undefined => {
    if (typeof value === 'string') {
        return { enabled: true, template: value };
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const profile = value as { enabled?: unknown; template?: unknown };
        return {
            enabled: profile.enabled !== false,
            template: String(profile.template ?? ''),
        };
    }
    return undefined;
};

export const getLanguageProfiles = (
    context: Pick<vscode.ExtensionContext, 'globalState'> = globalThis.context,
): Record<string, StoredLanguageProfile> => {
    const stored = context?.globalState.get<
        Record<string, StoredLanguageProfile>
    >(LANGUAGE_SETTINGS_KEY);
    if (stored) {
        const defaults = cloneDefaults();
        for (const [language, profile] of Object.entries(stored)) {
            if (defaults[language]) {
                defaults[language] = {
                    ...defaults[language],
                    ...profile,
                    runs: profile.runs?.map((run) => ({ ...run })),
                };
            }
        }
        return initializeSecondaryProfiles(defaults);
    }

    const profiles = cloneDefaults();
    const legacy = vscode.workspace.getConfiguration('cph');
    const selected = legacy.get<Record<string, unknown>>(
        'general.defaultLanguages',
    );
    if (selected && typeof selected === 'object') {
        for (const profile of Object.values(profiles)) profile.enabled = false;
        for (const [language, value] of Object.entries(selected)) {
            const parsed = legacyTemplate(value);
            if (profiles[language] && parsed) {
                Object.assign(profiles[language], parsed);
            }
        }
    }
    for (const [language, profile] of Object.entries(profiles)) {
        profile.command =
            legacy.get<string>(`language.${language}.Command`) ??
            profile.command;
        profile.args =
            legacy.get<string>(`language.${language}.Args`) ?? profile.args;
        if (profile.outputArg !== undefined) {
            profile.outputArg =
                legacy.get<string>(`language.${language}.OutputArg`) ??
                profile.outputArg;
        }
    }
    return initializeSecondaryProfiles(profiles);
};

export const saveLanguageProfiles = async (
    context: Pick<vscode.ExtensionContext, 'globalState'>,
    profiles: Record<string, StoredLanguageProfile>,
): Promise<void> => {
    await context.globalState.update(LANGUAGE_SETTINGS_KEY, profiles);
    context.globalState.setKeysForSync([LANGUAGE_SETTINGS_KEY]);
};
