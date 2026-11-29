import { existsSync, readdirSync, rmSync } from 'fs';
import path from 'path';
import * as vscode from 'vscode';

import config from './config';
import { deleteStoredProblem, getProbSaveLocation, getProblem } from './parser';
import {
    getCArgsPref,
    getCppArgsPref,
    getPythonArgsPref,
    getRubyArgsPref,
    getRustArgsPref,
    getJavaArgsPref,
    getJsArgsPref,
    getGoArgsPref,
    getHaskellArgsPref,
    getCSharpArgsPref,
    getCCommand,
    getCppCommand,
    getPythonCommand,
    getRubyCommand,
    getRustCommand,
    getJavaCommand,
    getJsCommand,
    getGoCommand,
    getHaskellCommand,
    getCSharpCommand,
} from './preferences';
import { Language, Problem } from './types';
import localize from './i18n';

const oc = vscode.window.createOutputChannel('exCPH');

/**
 * Get language based on file extension
 */
export const getLanguage = (srcPath: string): Language => {
    const extension = path.extname(srcPath).toLowerCase().replace('.', '');
    let langName: string | void = undefined;
    for (const [lang, ext] of Object.entries(config.extensions)) {
        if (ext === extension) {
            langName = lang;
        }
    }

    if (
        langName === undefined &&
        Object.hasOwnProperty.call(config.extensions, extension)
    ) {
        langName = extension;
    }

    if (langName === undefined) {
        throw new Error('Invalid extension');
    }
    if (langName === 'cc' || langName === 'cxx') langName = 'cpp';
    if (langName === 'haskell') langName = 'hs';

    switch (langName) {
        case 'cpp':
        case 'cc':
        case 'cxx': {
            return {
                name: langName,
                args: [...getCppArgsPref()],
                compiler: getCppCommand(),
                skipCompile: false,
            };
        }
        case 'c': {
            return {
                name: langName,
                args: [...getCArgsPref()],
                compiler: getCCommand(),
                skipCompile: false,
            };
        }
        case 'python': {
            return {
                name: langName,
                args: [...getPythonArgsPref()],
                compiler: getPythonCommand(),
                skipCompile: true,
            };
        }
        case 'ruby': {
            return {
                name: langName,
                args: [...getRubyArgsPref()],
                compiler: getRubyCommand(),
                skipCompile: true,
            };
        }
        case 'rust': {
            return {
                name: langName,
                args: [...getRustArgsPref()],
                compiler: getRustCommand(),
                skipCompile: false,
            };
        }
        case 'java': {
            return {
                name: langName,
                args: [...getJavaArgsPref()],
                compiler: getJavaCommand(),
                skipCompile: false,
            };
        }
        case 'js': {
            return {
                name: langName,
                args: [...getJsArgsPref()],
                compiler: getJsCommand(),
                skipCompile: true,
            };
        }
        case 'go': {
            return {
                name: langName,
                args: [...getGoArgsPref()],
                compiler: getGoCommand(),
                skipCompile: false,
            };
        }
        case 'haskell':
        case 'hs': {
            return {
                name: 'hs',
                args: [...getHaskellArgsPref()],
                compiler: getHaskellCommand(),
                skipCompile: false,
            };
        }
        case 'csharp': {
            return {
                name: langName,
                args: [...getCSharpArgsPref()],
                compiler: getCSharpCommand(),
                skipCompile: false,
            };
        }
    }
    throw new Error('Invalid State');
};

export const isValidLanguage = (srcPath: string): boolean => {
    const ext = path.extname(srcPath).toLowerCase().replace('.', '');
    return config.supportedExtensions.includes(ext);
};

export const isCodeforcesUrl = (url: URL): boolean => {
    return url.hostname.endsWith('codeforces.com');
};
export const isLuoguUrl = (url: URL): boolean => {
    return url.hostname.indexOf('luogu.com.cn') !== -1;
};
export const isAtCoderUrl = (url: URL): boolean => {
    return url.hostname === 'atcoder.jp';
};

export const ocAppend = (string: string) => {
    oc.append(string);
};

export const ocWrite = (string: string) => {
    oc.clear();
    oc.append(string);
};

export const ocShow = () => {
    oc.show();
};

export const ocHide = () => {
    oc.clear();
    oc.hide();
};

export const randomId = (index: number | null) => {
    if (index !== null) {
        return Math.floor(Date.now() + index);
    } else {
        return Math.floor(Date.now() + Math.random() * 100);
    }
};

/**
 * Check if file is supported. If not, shows an error dialog. Returns true if
 * unsupported.
 */
export const checkUnsupported = (srcPath: string): boolean => {
    if (srcPath === '') {
        vscode.window.showErrorMessage(
            localize('cph.utils.noActiveEditor', '未发现活动中的编辑器。'),
        );
        return true;
    }
    if (!isValidLanguage(srcPath)) {
        vscode.window.showErrorMessage(
            localize(
                'cph.utils.unsupported',
                '不支持的文件扩展名。支持的类型：{0}',
                config.supportedExtensions.join(', '),
            ),
        );
        return true;
    }
    return false;
};

/** Deletes the .prob problem file for a given source code path. */
export const deleteProblemFile = async (srcPath: string) => {
    const probPath = getProbSaveLocation(srcPath);
    try {
        deleteStoredProblem(srcPath);
    } catch (error) {
        globalThis.logger.error('Error while deleting problem file ', error);
    }

    // Sleep for half second
    await new Promise((resolve) => setTimeout(resolve, 500));

    // If the folder is now empty, remove the folder too
    const probFolder = path.dirname(probPath);
    const files = readdirSync(probFolder);
    if (files.length === 0) {
        try {
            rmSync(probFolder, { force: true });
        } catch (error) {
            globalThis.logger.error(
                'Error while deleting problem folder ',
                error,
            );
        }
    }
};

export const getProblemForDocument = (
    document: vscode.TextDocument | undefined,
): Problem | undefined => {
    if (document === undefined) {
        return undefined;
    }

    const srcPath = document.fileName;
    const probPath = getProbSaveLocation(srcPath);
    if (!existsSync(probPath)) {
        return undefined;
    }
    return getProblem(srcPath) ?? undefined;
};
