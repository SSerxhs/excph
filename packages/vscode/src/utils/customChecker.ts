import { tmpdir } from 'os';
import * as fs from 'fs';
import path from 'path';
import { CustomCheckerRun } from '../types';
import { getPythonCommand, getTimeOutPref } from '../preferences';
import type { LocalRun } from '../localRunController';
import { runProcess } from './runProcess';
import { effectivePythonCommand } from '../platform/runtime';

const ownedTempFiles = new Set<string>();
const ownedTempDirectories = new Set<string>();

/**
 * Creates temporary files for custom checker.
 */
export const createTempFiles = (input: string, output: string) => {
    const directory = fs.mkdtempSync(path.join(tmpdir(), 'excph-checker-'));
    ownedTempDirectories.add(directory);
    const inputPath = path.join(directory, 'input.in');
    const outputPath = path.join(directory, 'output.out');
    const writePrivateFile = (file: string, text: string) => {
        const descriptor = fs.openSync(file, 'wx', 0o600);
        ownedTempFiles.add(file);
        try {
            fs.writeFileSync(descriptor, text);
        } finally {
            fs.closeSync(descriptor);
        }
    };

    try {
        fs.chmodSync(directory, 0o700);
        writePrivateFile(inputPath, input);
        writePrivateFile(outputPath, output);
    } catch (error) {
        deleteTempFiles(inputPath, outputPath);
        throw error;
    }

    return { inputPath, outputPath };
};

/**
 * Deletes temporary files.
 */
export const deleteTempFiles = (inputPath: string, outputPath: string) => {
    for (const file of [inputPath, outputPath]) {
        if (!ownedTempFiles.has(file)) continue;
        try {
            if (fs.existsSync(file)) fs.unlinkSync(file);
            ownedTempFiles.delete(file);
        } catch (err) {
            globalThis.logger.error(
                'Error cleaning up checker temp file:',
                file,
                err,
            );
        }
    }
    for (const directory of new Set([
        path.dirname(inputPath),
        path.dirname(outputPath),
    ])) {
        if (!ownedTempDirectories.has(directory)) continue;
        try {
            // Non-recursive removal refuses any unrecognized contents.
            fs.rmdirSync(directory);
            ownedTempDirectories.delete(directory);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                ownedTempDirectories.delete(directory);
            else globalThis.logger?.error?.('无法清理判题临时目录', error);
        }
    }
};

/**
 * Gets the computed python command for the current platform.
 */
export const getEffectivePythonCommand = () =>
    effectivePythonCommand(getPythonCommand());

/**
 * Orchestrates the custom checker execution.
 */
export const executeCustomChecker = async (
    checkerPath: string,
    input: string,
    output: string,
    run?: LocalRun,
    files?: { inputFile?: string; outputFile?: string },
): Promise<CustomCheckerRun> => {
    // Borrowed testcase/result files survive checker cleanup. Only text
    // arguments need checker-owned temporary files.
    const temporary =
        files?.inputFile && files.outputFile
            ? undefined
            : createTempFiles(input, output);
    const inputPath = files?.inputFile ?? temporary!.inputPath;
    const outputPath = files?.outputFile ?? temporary!.outputPath;
    const pythonCommand = getEffectivePythonCommand();
    const args = [checkerPath, inputPath, outputPath];
    const fullCommand = `${pythonCommand} ${args.join(' ')}`;

    try {
        return {
            command: fullCommand,
            ...(await runProcess(pythonCommand, args, {
                run,
                captureOutput: files === undefined,
                timeoutMs: getTimeOutPref(),
                spawnOptions: {
                    cwd: path.dirname(checkerPath),
                    env: { ...process.env, DEBUG: 'true', CPH: 'true' },
                },
            })),
        };
    } finally {
        if (temporary)
            deleteTempFiles(temporary.inputPath, temporary.outputPath);
    }
};
