import { platform } from 'os';
import path from 'path';

export const hostPlatform = (): NodeJS.Platform => platform();

export const isWindows = (target: NodeJS.Platform = hostPlatform()): boolean =>
    target === 'win32';

export const effectivePythonCommand = (
    command: string,
    target: NodeJS.Platform = hostPlatform(),
): string => isWindows(target) && command === 'python3' ? 'python' : command;

export const dotnetAppHostName = (target: NodeJS.Platform = hostPlatform()): string =>
    isWindows(target) ? '.cphcsrun.exe' : '.cphcsrun';

export const supportsPeakMemory = (
    target: NodeJS.Platform = hostPlatform(),
    architecture: string = process.arch,
): boolean => isWindows(target) && architecture === 'x64';

export const windowsSystemExecutable = (...segments: string[]): string =>
    path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...segments);
