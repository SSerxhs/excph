import * as vscode from 'vscode';
import path from 'path';
import config from './config';
import { getLanguageProfiles } from './languageSettingsStore';
import type { RunProfile } from './types';

export type RunProfileChoice = { id: RunProfile; name: string };

let judgeSourcePath: string | undefined;

export const languageForSource = (srcPath?: string): string => {
    const extension = path.extname(srcPath ?? '').slice(1).toLowerCase();
    const language = Object.entries(config.extensions).find(([, value]) => value === extension)?.[0];
    return language === 'cc' || language === 'cxx' ? 'cpp' : language === 'hs' ? 'haskell' : language ?? 'cpp';
};

export const setRunProfileSource = (srcPath?: string): void => {
    judgeSourcePath = srcPath;
    void vscode.commands.executeCommand('setContext', 'excph.hasSecondRun', isSecondRunEnabled());
};

export const isSecondRunEnabled = (): boolean => readRunProfiles().length > 1;

export const maxLanguageRunCount = (): number => Math.max(1,
    ...Object.values(getLanguageProfiles()).map((profile) => profile.runs?.length ?? 1));

export const readRunProfileNames = (): [string, string] => {
    const profiles = readRunProfiles();
    return [profiles[0].name, profiles[1]?.name ?? '运行 2'];
};

export const readRunProfiles = (srcPath = judgeSourcePath ?? vscode.window?.activeTextEditor?.document.uri.fsPath): RunProfileChoice[] => {
    const profiles = getLanguageProfiles()[languageForSource(srcPath)]?.runs;
    return profiles?.length ? profiles.map(({ id, name }) => ({ id, name })) : [{ id: 1, name: '运行' }];
};
