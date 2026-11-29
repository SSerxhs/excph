import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
    BuiltinCheckerId,
    BuiltinCheckerResult,
} from '../builtinCheckers';
import type { LocalRun } from '../localRunController';
import type { CheckerOutput } from './builtinFileChecker';
import { runProcess } from './runProcess';

const REPORT_LIMIT_BYTES = 64 * 1024;

export const bundledTestlibChecker = (): string | undefined => {
    if (process.platform !== 'win32' || process.arch !== 'x64') return;
    const roots = [
        globalThis.context?.extensionPath,
        path.resolve(__dirname, '..'),
        path.resolve(__dirname, '../..'),
    ];
    return roots
        .filter((root): root is string => Boolean(root))
        .map((root) => path.join(root, 'native/win32-x64/testlib-checker.exe'))
        .find((file) => fs.existsSync(file));
};

/** Extract only original testlib positions, never the accompanying excerpts. */
export const testlibFailureLocation = (report: string): string | undefined => {
    const difference =
        /^(?:wrong answer|wrong output format) (\d{1,10})(?:st|nd|rd|th) (lines|words|numbers) differ\b/.exec(
            report,
        );
    if (difference)
        return `第 ${difference[1]} ${
            difference[2] === 'lines' ? '行' : '项'
        }不同`;
    const token = /\[(\d{1,10})(?:st|nd|rd|th) token\]\s*$/.exec(report);
    if (token) return `第 ${token[1]} 项不同`;
    const missing =
        /^wrong answer Answer contains longer sequence \[length = \d{1,10}\], but output contains (\d{1,10}) elements\s*$/.exec(
            report,
        );
    if (missing) return `实际输出缺少第 ${Number(missing[1]) + 1} 项`;
    const extra =
        /^wrong answer Output contains longer sequence \[length = \d{1,10}\], but answer contains (\d{1,10}) elements\s*$/.exec(
            report,
        );
    if (extra) return `实际输出多出第 ${Number(extra[1]) + 1} 项`;
    if (
        /^(?:wrong answer|wrong output format) (?:Participant output contains extra tokens|Extra information in the output file)\s*$/.test(
            report,
        )
    )
        return '实际输出有多余项';
    if (
        /^(?:wrong answer|wrong output format) Unexpected (?:EOF|end of file)\b/.test(
            report,
        )
    )
        return '实际输出提前结束';
    return undefined;
};

export const runNativeFileChecker = async (
    id: BuiltinCheckerId,
    expected: CheckerOutput,
    actual: CheckerOutput,
    run?: LocalRun,
    options: { input?: CheckerOutput; timeoutMs?: number } = {},
): Promise<(BuiltinCheckerResult & { cancelled?: boolean }) | undefined> => {
    if (id === 'trimcmp') return undefined;
    const executable = bundledTestlibChecker();
    if (!executable) return undefined;
    if (run?.cancelled)
        return { pass: false, verdict: 'WA', message: 'WA', cancelled: true };
    let directory: string | undefined;
    const owned: string[] = [];
    const asFile = (source: CheckerOutput, name: string) => {
        if ('file' in source) return source.file;
        if (!directory) {
            directory = fs.mkdtempSync(
                path.join(os.tmpdir(), 'excph-testlib-'),
            );
            fs.chmodSync(directory, 0o700);
        }
        const file = path.join(directory, name);
        const descriptor = fs.openSync(file, 'wx', 0o600);
        owned.push(file);
        try {
            fs.writeFileSync(descriptor, source.text);
        } finally {
            fs.closeSync(descriptor);
        }
        return file;
    };
    try {
        const inputFile = asFile(options.input ?? { text: '' }, 'input.in');
        const actualFile = asFile(actual, 'actual.out');
        const expectedFile = asFile(expected, 'expected.out');
        const checked = await runProcess(
            executable,
            [id, inputFile, actualFile, expectedFile],
            {
                run,
                timeoutMs: options.timeoutMs ?? 10000,
                outputLimitBytes: REPORT_LIMIT_BYTES,
                spawnOptions: { cwd: path.dirname(executable) },
            },
        );
        if (checked.cancelled || run?.cancelled)
            return {
                pass: false,
                verdict: 'WA',
                message: 'WA',
                cancelled: true,
            };
        if (
            checked.timeOut ||
            checked.error ||
            checked.signal ||
            checked.code === null ||
            checked.code === 3 ||
            ![0, 1, 2].includes(checked.code)
        )
            return { pass: false, verdict: 'ERR', message: 'ERR' };
        const pass = checked.code === 0;
        return {
            pass,
            verdict: pass ? 'AC' : 'WA',
            message: pass ? 'AC' : 'WA',
            location: pass ? undefined : testlibFailureLocation(checked.stderr),
        };
    } finally {
        for (const file of owned) {
            try {
                fs.unlinkSync(file);
            } catch (error) {
                globalThis.logger?.error?.('无法清理判题临时文件', error);
            }
        }
        if (directory) {
            try {
                fs.rmdirSync(directory);
            } catch (error) {
                globalThis.logger?.error?.('无法清理判题临时目录', error);
            }
        }
    }
};
