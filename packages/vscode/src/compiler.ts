import path from 'path';
import {
    copyFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
} from 'fs';
import crypto from 'crypto';
import { getLanguage, ocHide, ocShow, ocWrite } from './utils';
import type { Language, RunProfile } from './types';
import { getLanguageProfiles } from './languageSettingsStore';
import type { LocalRun } from './localRunController';
import {
    getCOutputArgPref,
    getCppOutputArgPref,
    getSaveLocationPref,
    getHideStderrorWhenCompiledOK,
    getDefaultOnlineJudge,
} from './preferences';
import { toAsciiFilename } from './utilsPure';
import { runProcess } from './utils/runProcess';
import { parseCommandArguments } from './commandArguments';
import { dotnetAppHostName, hostPlatform } from './platform/runtime';

export let onlineJudgeEnv = getDefaultOnlineJudge();
export const setOnlineJudgeEnv = (value: boolean) => {
    onlineJudgeEnv = value;
};

export type Compilation = {
    readonly runProfile?: RunProfile;
    readonly srcPath: string;
    readonly language: Language;
    readonly binPath: string;
    readonly projectPath?: string;
    readonly onlineJudge: boolean;
    readonly outputArg: string;
    readonly cacheHit?: boolean;
    readonly cacheMarkerPath?: string;
    readonly cacheGroupPath?: string;
    dispose(): void;
};

const compilationArtifactExists = (
    language: Language,
    binPath: string,
): boolean => {
    if (language.name === 'csharp' && language.compiler.includes('dotnet')) {
        return existsSync(
            path.join(
                binPath,
                dotnetAppHostName(),
            ),
        );
    }
    return existsSync(binPath);
};

const safeResetCacheDirectory = (directory: string, group: string) => {
    const resolved = path.resolve(directory);
    if (path.dirname(resolved) !== path.resolve(group))
        throw new Error('编译缓存路径无效，无法重建。');
    rmSync(resolved, { recursive: true, force: true });
    mkdirSync(resolved, { recursive: true });
};

/** Only this invocation's directory is disposable; never glob adjacent files. */
export const createCompilation = (srcPath: string, runProfile: RunProfile = 1): Compilation => {
    let language = getLanguage(srcPath);
    let outputArg =
        language.name === 'c' ? getCOutputArgPref() : getCppOutputArgPref();
    const profile = getLanguageProfiles()[language.name === 'hs' ? 'haskell' : language.name];
    const configuredRun = profile?.runs?.find((run) => run.id === runProfile) ?? profile?.runs?.[0];
    if (configuredRun) {
        language = { ...language, compiler: configuredRun.command, args: parseCommandArguments(configuredRun.args) };
        outputArg = configuredRun.outputArg ?? profile.outputArg ?? outputArg;
    } else if (runProfile === 2) {
        language = {
            ...language,
            compiler: profile?.secondaryCommand?.trim() || language.compiler,
            args: profile?.secondaryArgs === undefined
                ? [...language.args]
                : parseCommandArguments(profile.secondaryArgs),
        };
        outputArg = profile?.secondaryOutputArg ?? outputArg;
    }
    if (language.skipCompile) {
        return {
            runProfile,
            srcPath,
            language,
            binPath: srcPath,
            onlineJudge: onlineJudgeEnv,
            outputArg,
            cacheHit: true,
            dispose() {},
        };
    }
    const base = getSaveLocationPref() || path.dirname(srcPath);
    const cacheRoot = path.join(base, '.cph-compile-cache');
    const cacheGroupPath = path.join(
        cacheRoot,
        crypto.createHash('sha256').update(path.resolve(srcPath)).update(`\0${runProfile}`).digest('hex'),
    );
    const source = existsSync(srcPath)
        ? readFileSync(srcPath)
        : Buffer.alloc(0);
    const key = crypto
        .createHash('sha256')
        .update(source)
        .update(
            JSON.stringify({
                version: 2,
                language,
                outputArg,
                onlineJudge: onlineJudgeEnv,
                platform: hostPlatform(),
            }),
        )
        .digest('hex');
    const directory = path.join(cacheGroupPath, key);
    const dotnet =
        language.name === 'csharp' && language.compiler.includes('dotnet');
    const binPath = dotnet
        ? path.join(directory, 'output')
        : path.join(
              directory,
              language.name === 'java'
                  ? `${path.parse(srcPath).name}.class`
                  : `${toAsciiFilename(path.parse(srcPath).name)}.bin`,
          );
    const cacheMarkerPath = path.join(directory, '.complete');
    const cacheHit =
        existsSync(cacheMarkerPath) &&
        compilationArtifactExists(language, binPath);
    if (!cacheHit) {
        mkdirSync(cacheGroupPath, { recursive: true });
        safeResetCacheDirectory(directory, cacheGroupPath);
    }
    return {
        runProfile,
        srcPath,
        language,
        binPath,
        projectPath: dotnet
            ? path.join(directory, 'project', '.cphcsrun.csproj')
            : undefined,
        onlineJudge: onlineJudgeEnv,
        outputArg,
        cacheHit,
        cacheMarkerPath,
        cacheGroupPath,
        dispose() {
            // Persistent compilation output is owned by the cache.
        },
    };
};

const markCompilationComplete = (program: Compilation) => {
    if (!program.cacheMarkerPath || !program.cacheGroupPath) return;
    writeFileSync(program.cacheMarkerPath, '1', 'utf8');
    const current = path.dirname(program.cacheMarkerPath);
    for (const entry of readdirSync(program.cacheGroupPath, {
        withFileTypes: true,
    })) {
        if (!entry.isDirectory()) continue;
        const candidate = path.resolve(program.cacheGroupPath, entry.name);
        if (
            candidate !== current &&
            path.dirname(candidate) === path.resolve(program.cacheGroupPath)
        ) {
            rmSync(candidate, { recursive: true, force: true });
        }
    }
};

const discardIncompleteCompilation = (program: Compilation) => {
    if (!program.cacheMarkerPath || !program.cacheGroupPath) return;
    const directory = path.resolve(path.dirname(program.cacheMarkerPath));
    if (path.dirname(directory) !== path.resolve(program.cacheGroupPath))
        throw new Error(
            '编译缓存路径无效，无法清理。',
        );
    rmSync(directory, { recursive: true, force: true });
};

export const getFlags = (program: Compilation): string[] => {
    const { language, srcPath, binPath, onlineJudge, outputArg } = program;
    const args = language.args;
    switch (language.name) {
        case 'cpp':
        case 'cc':
        case 'cxx':
            return [
                srcPath,
                outputArg,
                binPath,
                ...args,
                '-D', 'DEBUG', '-D', 'CPH',
                ...(onlineJudge ? ['-D', 'ONLINE_JUDGE'] : []),
            ];
        case 'c':
            return [
                srcPath,
                outputArg,
                binPath,
                ...args,
                ...(onlineJudge ? ['-D', 'ONLINE_JUDGE'] : []),
            ];
        case 'rust':
            return [srcPath, '-o', binPath, ...args];
        case 'go':
            return ['build', ...args, '-o', binPath, srcPath];
        case 'java':
            return [srcPath, '-d', path.dirname(binPath), ...args];
        case 'hs':
            return [
                srcPath,
                '-o',
                binPath,
                '-no-keep-hi-files',
                '-no-keep-o-files',
                ...args,
            ];
        case 'csharp': {
            if (program.projectPath) {
                return [
                    'build',
                    program.projectPath,
                    '-c',
                    'Release',
                    '-o',
                    binPath,
                    '--force',
                    ...args,
                    ...(onlineJudge
                        ? ['/p:DefineConstants=TRACE%3BONLINE_JUDGE']
                        : []),
                ];
            }
            return [
                `-out:${binPath}`,
                ...args,
                ...(onlineJudge ? ['-define:ONLINE_JUDGE'] : []),
                srcPath,
            ];
        }
        default:
            throw new Error(`没有为 ${language.name} 配置编译器。`);
    }
};

/** The caller owns saving the source, cancellation and artifact cleanup. */
export const compileFile = async (
    program: Compilation,
    run: LocalRun,
): Promise<boolean> => {
    let completed = program.language.skipCompile || Boolean(program.cacheHit);
    try {
        run.checkCancelled();
        ocHide();
        if (program.language.skipCompile || program.cacheHit) return true;
        const execute = async (args: string[]) => {
            const result = await runProcess(program.language.compiler, args, {
                run,
                spawnOptions: { cwd: path.dirname(program.srcPath), shell: false },
            });
            if (result.cancelled) run.checkCancelled();
            if (result.code !== 0 || result.signal !== null || result.error) {
                ocWrite(
                    `Compilation failed (${
                        result.error ?? result.signal ?? result.code
                    }):\n` +
                        result.stdout +
                        result.stderr,
                );
                ocShow();
                return false;
            }
            if (!getHideStderrorWhenCompiledOK() && result.stderr.trim()) {
                ocWrite(result.stderr);
                ocShow();
            }
            return true;
        };

        if (program.projectPath) {
            const projectDir = path.dirname(program.projectPath);
            mkdirSync(projectDir, { recursive: true });
            if (
                !(await execute([
                    'new',
                    'console',
                    '--no-restore',
                    '-o',
                    projectDir,
                    '--name',
                    '.cphcsrun',
                ]))
            )
                return false;
            run.checkCancelled();
            copyFileSync(program.srcPath, path.join(projectDir, 'Program.cs'));
        }
        run.checkCancelled();
        const success = await execute(getFlags(program));
        if (success) {
            markCompilationComplete(program);
            completed = true;
        }
        return success;
    } finally {
        if (!completed) discardIncompleteCompilation(program);
    }
};
