import { workspace } from 'vscode';
import type { prefSection } from './types';
import fs from 'fs';
import * as vscode from 'vscode';
import localize from './i18n';
import type { LanguagePreferences } from '@cph/protocol';
import {
    fileNameSettings,
    problemIndexCaseSettings,
    resolveProblemIndexCase,
    legacyFileNameComposition,
    type FileNameComposition,
    type FileNameSite,
} from './fileName';
import {
    getLanguageProfiles,
    type StoredLanguageProfile,
} from './languageSettingsStore';
import { resolveLocalTimeLimit } from './localTimeLimit';
import { parseCommandArguments } from './commandArguments';
import { normalizeTemplateLocation } from './sourceTemplate';
import { readRunProfiles } from './runProfiles';

const getPreference = (section: prefSection): any => {
    const ret = workspace.getConfiguration('excph').get(section);
    return ret;
};

const generalPreferenceSections: prefSection[] = [
    'general.saveLocation',
    'general.timeOut',
    'general.hideStderrorWhenCompiledOK',
    'general.ignoreSTDERROR',
    'general.defaultOnlineJudge',
    'general.includeProblemIndex',
    'general.problemIndexCase',
    'general.codeforcesFileNameStyle',
    'general.useShortLuoguName',
    'general.atCoderFileNameStyle',
];

export const migrateLegacyPreferences = async (): Promise<void> => {
    const legacy = workspace.getConfiguration('cph');
    const current = workspace.getConfiguration('excph');
    for (const section of generalPreferenceSections) {
        const oldValue = legacy.inspect(section);
        const newValue = current.inspect(section);
        if (
            oldValue?.globalValue !== undefined &&
            newValue?.globalValue === undefined
        ) {
            await current.update(
                section,
                oldValue.globalValue,
                vscode.ConfigurationTarget.Global,
            );
        }
        if (
            oldValue?.workspaceValue !== undefined &&
            newValue?.workspaceValue === undefined
        ) {
            await current.update(
                section,
                oldValue.workspaceValue,
                vscode.ConfigurationTarget.Workspace,
            );
        }
    }
    await Promise.all([
        migrateFileNameStyle(
            current,
            legacy,
            'general.codeforcesFileNameStyle',
            'general.useShortCodeForcesName',
        ),
        migrateFileNameStyle(
            current,
            legacy,
            'general.atCoderFileNameStyle',
            'general.useShortAtCoderName',
        ),
    ]);
    await migrateFileNameParts(current);
    await migrateProblemIndexCases(current);
};

const migrateProblemIndexCases = async (
    current: vscode.WorkspaceConfiguration,
): Promise<void> => {
    const legacy = current.inspect<string>('general.problemIndexCase');
    for (const key of Object.values(problemIndexCaseSettings)) {
        const existing = current.inspect<string>(key);
        for (const [level, target] of [
            ['globalValue', vscode.ConfigurationTarget.Global],
            ['workspaceValue', vscode.ConfigurationTarget.Workspace],
        ] as const) {
            const value = legacy?.[level];
            if (existing?.[level] !== undefined ||
                (value !== 'preserve' && value !== 'upper' && value !== 'lower'))
                continue;
            await current.update(key, value, target);
        }
    }
};

const migrateFileNameParts = async (
    current: vscode.WorkspaceConfiguration,
): Promise<void> => {
    const include = current.inspect<boolean>('general.includeProblemIndex');
    const legacyKeys = {
        codeforces: 'general.codeforcesFileNameStyle',
        atcoder: 'general.atCoderFileNameStyle',
        luogu: 'general.useShortLuoguName',
        other: undefined,
    };
    for (const site of Object.keys(fileNameSettings) as FileNameSite[]) {
        const key = fileNameSettings[site];
        const existing = current.inspect<string>(key);
        const legacyKey = legacyKeys[site];
        const style = legacyKey ? current.inspect(legacyKey) : undefined;
        for (const [level, target] of [
            ['globalValue', vscode.ConfigurationTarget.Global],
            ['workspaceValue', vscode.ConfigurationTarget.Workspace],
        ] as const) {
            if (existing?.[level] !== undefined) continue;
            if (include?.[level] === undefined && style?.[level] === undefined) continue;
            const value = legacyFileNameComposition(
                site,
                style?.[level] ?? style?.globalValue,
                include?.[level] ?? include?.globalValue ?? false,
            );
            await current.update(key, value, target);
        }
    }
};

const migrateFileNameStyle = async (
    current: vscode.WorkspaceConfiguration,
    legacy: vscode.WorkspaceConfiguration,
    styleSection:
        | 'general.codeforcesFileNameStyle'
        | 'general.atCoderFileNameStyle',
    oldBooleanSection:
        | 'general.useShortCodeForcesName'
        | 'general.useShortAtCoderName',
): Promise<void> => {
    const style = current.inspect<string>(styleSection);
    const currentOld = current.inspect<boolean>(oldBooleanSection);
    const legacyOld = legacy.inspect<boolean>(oldBooleanSection);
    if (style?.globalValue === undefined) {
        const oldValue = currentOld?.globalValue ?? legacyOld?.globalValue;
        if (oldValue !== undefined) {
            await current.update(
                styleSection,
                oldValue ? 'short' : 'long',
                vscode.ConfigurationTarget.Global,
            );
        }
    }
    if (style?.workspaceValue === undefined) {
        const oldValue =
            currentOld?.workspaceValue ?? legacyOld?.workspaceValue;
        if (oldValue !== undefined) {
            await current.update(
                styleSection,
                oldValue ? 'short' : 'long',
                vscode.ConfigurationTarget.Workspace,
            );
        }
    }
    const cleanup: Thenable<void>[] = [];
    if (currentOld?.globalValue !== undefined) {
        cleanup.push(
            current.update(
                oldBooleanSection,
                undefined,
                vscode.ConfigurationTarget.Global,
            ),
        );
    }
    if (currentOld?.workspaceValue !== undefined) {
        cleanup.push(
            current.update(
                oldBooleanSection,
                undefined,
                vscode.ConfigurationTarget.Workspace,
            ),
        );
    }
    if (legacyOld?.globalValue !== undefined) {
        cleanup.push(
            legacy.update(
                oldBooleanSection,
                undefined,
                vscode.ConfigurationTarget.Global,
            ),
        );
    }
    if (legacyOld?.workspaceValue !== undefined) {
        cleanup.push(
            legacy.update(
                oldBooleanSection,
                undefined,
                vscode.ConfigurationTarget.Workspace,
            ),
        );
    }
    await Promise.all(cleanup);
};

export const updatePreference = (
    section: prefSection,
    value: any,
    target: vscode.ConfigurationTarget,
) => {
    return workspace.getConfiguration('excph').update(section, value, target);
};

export const getSaveLocationPref = (): string => {
    const pref = getPreference('general.saveLocation');
    const validSaveLocation = pref == '' || fs.existsSync(pref);
    if (!validSaveLocation) {
        vscode.window.showErrorMessage(
            localize(
                'cph.preferences.invalidSaveLocation',
                '保存位置无效，已恢复为默认值。路径不存在：{0}',
                pref,
            ),
        );
        updatePreference(
            'general.saveLocation',
            '',
            vscode.ConfigurationTarget.Global,
        );
        return '';
    }
    return pref;
};

export const getHideStderrorWhenCompiledOK = (): boolean =>
    getPreference('general.hideStderrorWhenCompiledOK');

export const getDefaultOnlineJudge = (): boolean =>
    getPreference('general.defaultOnlineJudge');

export const getSubmissionLanguagePreferences = (): LanguagePreferences => ({
    python:
        getPreference('submission.pythonRuntimePreference') === 'python'
            ? 'python'
            : 'pypy',
    cpp:
        getPreference('submission.cppCompilerPreference') === 'clang'
            ? 'clang'
            : 'gnu',
});

export const getIgnoreSTDERRORPref = (): boolean =>
    getPreference('general.ignoreSTDERROR');

export const getTimeOutPref = (): number =>
    resolveLocalTimeLimit(undefined, getPreference('general.timeOut'));

const languageProfile = (language: string): StoredLanguageProfile => {
    const profile = getLanguageProfiles()[language];
    const first = profile.runs?.[0];
    return first ? { ...profile, command: first.command, args: first.args } : profile;
};

const languageArgs = (language: string): string[] =>
    parseCommandArguments(languageProfile(language).args);

export const getCArgsPref = (): string[] => languageArgs('c');

export const getCOutputArgPref = (): string =>
    languageProfile('c').outputArg ?? '-o';

export const getCppArgsPref = (): string[] => languageArgs('cpp');

export const getCppOutputArgPref = (): string =>
    languageProfile('cpp').outputArg ?? '-o';

export const getPythonArgsPref = (): string[] => languageArgs('python');

export const getRubyArgsPref = (): string[] => languageArgs('ruby');

export const getHaskellArgsPref = (): string[] => languageArgs('haskell');

export const getRustArgsPref = (): string[] => languageArgs('rust');

export const getJavaArgsPref = (): string[] => languageArgs('java');

export const getJsArgsPref = (): string[] => languageArgs('js');

export const getGoArgsPref = (): string[] => languageArgs('go');

export const getCSharpArgsPref = (): string[] => languageArgs('csharp');

export const getOutputViewSettings =
    (srcPath?: string): import('./types').OutputViewSettings => ({
        outputLayout:
            getPreference('general.outputLayout') === 'stacked'
                ? 'stacked'
                : 'sideBySide',
        defaultTimeLimitMs: resolveLocalTimeLimit(undefined, getTimeOutPref()),
        runProfiles: readRunProfiles(srcPath),
    });

const supportedLanguageChoices = [
    'cpp',
    'python',
    'rust',
    'c',
    'js',
    'java',
    'ruby',
    'csharp',
    'go',
    'haskell',
] as const;
const supportedLanguageChoiceSet = new Set<string>(supportedLanguageChoices);

export type ProblemIndexCase = 'preserve' | 'upper' | 'lower';
export const getProblemIndexCase = (site?: FileNameSite): ProblemIndexCase => {
    const config = workspace.getConfiguration('excph');
    return resolveProblemIndexCase(
        site ? config.inspect(problemIndexCaseSettings[site]) : undefined,
        config.inspect('general.problemIndexCase'),
    );
};
export const wordRegex = (): string => {
    return '[\\p{L}]+|[0-9]+';
};
export const getFileNameComposition = (site: FileNameSite): FileNameComposition => {
    const value = getPreference(fileNameSettings[site]);
    return typeof value === 'string' &&
        /^(?:contest(?:-index)?(?:-title)?|index(?:-title)?|title)$/.test(value)
        ? value as FileNameComposition
        : 'title';
};
export type LanguageTemplatePreference = {
    language: string;
    template: string | null;
};

export const getDefaultLanguagesPref = (): LanguageTemplatePreference[] => {
    return Object.entries(getLanguageProfiles())
        .filter(
            ([language, profile]) =>
                supportedLanguageChoiceSet.has(language) && profile.enabled,
        )
        .map(([language, profile]) => ({
            language,
            template: normalizeTemplateLocation(profile.template),
        }));
};

export const getLanguageTemplateFileLocation = (
    language: string,
    configured: LanguageTemplatePreference[],
): string | null =>
    configured.find((item) => item.language === language)?.template ?? null;
export const doTemplateFileVariableReplacement = (): boolean => {
    return false;
};

export const getCCommand = (): string => languageProfile('c').command || 'gcc';
export const getCppCommand = (): string =>
    languageProfile('cpp').command || 'g++';
export const getPythonCommand = (): string =>
    languageProfile('python').command || 'python3';
export const getRubyCommand = (): string =>
    languageProfile('ruby').command || 'ruby';
export const getRustCommand = (): string =>
    languageProfile('rust').command || 'rustc';
export const getJavaCommand = (): string =>
    languageProfile('java').command || 'javac';
export const getJsCommand = (): string =>
    languageProfile('js').command || 'node';
export const getGoCommand = (): string => languageProfile('go').command || 'go';
export const getHaskellCommand = (): string =>
    languageProfile('haskell').command || 'ghc';
export const getCSharpCommand = (): string =>
    languageProfile('csharp').command || 'dotnet';
export const getLanguageChoices = (): string[] => [...supportedLanguageChoices];
