import fs from 'fs';
import os from 'os';
import path from 'path';
import { supportsPeakMemory } from '../platform/runtime';

type MemoryReport = {
    peakMemoryBytes?: number;
    retryWithoutMemory?: boolean;
    launchErrorCode?: number;
};

export const prepareMemoryExecution = (command: string, args: string[]) => {
    if (!supportsPeakMemory()) return;
    const roots = [
        globalThis.context?.extensionPath,
        path.resolve(__dirname, '..'),
        path.resolve(__dirname, '../..'),
    ];
    const helper = roots
        .filter((root): root is string => Boolean(root))
        .map((root) => path.join(root, 'native/win32-x64/memory-runner.exe'))
        .find((file) => fs.existsSync(file));
    if (!helper) return;
    let directory: string;
    try {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'excph-memory-'));
    } catch {
        return;
    }
    const report = path.join(directory, 'result.json');
    const stop = path.join(directory, 'stop');
    return {
        command: helper,
        args: [report, stop, command, ...args],
        stop: () => {
            try {
                fs.writeFileSync(stop, '');
                return true;
            } catch {
                return false;
            }
        },
        finish: (): MemoryReport => {
            try {
                if (fs.statSync(report).size > 1024) return {};
                const value = JSON.parse(fs.readFileSync(report, 'utf8'));
                return {
                    peakMemoryBytes:
                        Number.isSafeInteger(value.peakMemoryBytes) &&
                        value.peakMemoryBytes > 0
                            ? value.peakMemoryBytes
                            : undefined,
                    retryWithoutMemory: value.retryWithoutMemory === 1,
                    launchErrorCode: Number.isInteger(value.launchErrorCode)
                        ? value.launchErrorCode
                        : undefined,
                };
            } catch {
                return {};
            } finally {
                try {
                    fs.rmSync(directory, { recursive: true, force: true });
                } catch {
                    /* Best effort after shutdown. */
                }
            }
        },
    };
};
