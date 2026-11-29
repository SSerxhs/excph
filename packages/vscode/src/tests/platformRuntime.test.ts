import path from 'path';
import {
    dotnetAppHostName, effectivePythonCommand, isWindows,
    supportsPeakMemory, windowsSystemExecutable,
} from '../platform/runtime';

test.each(['win32', 'darwin', 'linux'] as const)('runtime choices for %s', (target) => {
    expect(isWindows(target)).toBe(target === 'win32');
    expect(effectivePythonCommand('python3', target)).toBe(target === 'win32' ? 'python' : 'python3');
    expect(dotnetAppHostName(target)).toBe(target === 'win32' ? '.cphcsrun.exe' : '.cphcsrun');
    expect(supportsPeakMemory(target, 'x64')).toBe(target === 'win32');
    expect(supportsPeakMemory(target, 'arm64')).toBe(false);
    for (const command of ['/opt/My Python/python3', 'C:\\My Python\\python.exe', 'pypy3'])
        expect(effectivePythonCommand(command, target)).toBe(command);
});

test('Windows system executables keep Windows separators even when inspected from another host', () => {
    expect(windowsSystemExecutable('taskkill.exe')).toBe(
        path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
    );
});
