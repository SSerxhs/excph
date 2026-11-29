import path from 'path';
import { getTimeOutPref } from './preferences';
import type { Compilation } from './compiler';
import type { LocalRun } from './localRunController';
import { runProcess } from './utils/runProcess';
import { resolveLocalTimeLimit } from './localTimeLimit';
import { dotnetAppHostName, effectivePythonCommand } from './platform/runtime';
import {
    createRunOutputFile,
    deleteRunOutputFile,
} from './utils/runOutputFiles';

export const executionCommand = (
    program: Compilation,
): { command: string; args: string[] } => {
    const { language, binPath } = program;
    switch (language.name) {
        case 'python':
        case 'ruby':
        case 'js':
            return {
                command: effectivePythonCommand(language.compiler),
                args: [...language.args, binPath],
            };
        case 'java': {
            const compilerName = path.basename(language.compiler);
            const command =
                path.dirname(language.compiler) !== '.' &&
                /^javac(?:\.exe)?$/i.test(compilerName)
                    ? path.join(
                          path.dirname(language.compiler),
                          /\.exe$/i.test(compilerName) ? 'java.exe' : 'java',
                      )
                    : 'java';
            return {
                command,
                args: [
                    ...(program.onlineJudge ? ['-DONLINE_JUDGE'] : []),
                    '-cp',
                    path.dirname(binPath),
                    path.parse(binPath).name,
                ],
            };
        }
        case 'csharp':
            return program.projectPath
                ? {
                      command: path.join(binPath, dotnetAppHostName()),
                      args: [],
                  }
                : { command: 'mono', args: [binPath] };
        default:
            return { command: binPath, args: [] };
    }
};

export const runTestCase = async (
    program: Compilation,
    input: string,
    run: LocalRun,
    localTimeLimitMs?: number,
    files?: { inputFile?: string; fileOutput?: boolean },
) => {
    const { command, args } = executionCommand(program);
    const stdoutFile =
        files?.fileOutput && !run.cancelled
            ? createRunOutputFile(program.srcPath)
            : undefined;
    try {
        const result = await runProcess(command, args, {
            input,
            inputFile: files?.inputFile,
            stdoutFile,
            run,
            timeoutMs: resolveLocalTimeLimit(
                localTimeLimitMs,
                getTimeOutPref(),
            ),
            measureMemory: true,
            spawnOptions: {
                cwd: path.dirname(program.srcPath),
                env: { ...process.env, DEBUG: 'true', CPH: 'true' },
            },
        });
        if (!result.stdoutFile) deleteRunOutputFile(stdoutFile);
        return result;
    } catch (error) {
        deleteRunOutputFile(stdoutFile);
        throw error;
    }
};
