import { execFile, spawn, SpawnOptionsWithoutStdio } from 'child_process';
import { StringDecoder } from 'string_decoder';
import { closeSync, createReadStream, createWriteStream, openSync } from 'fs';
import type { Run } from '../types';
import type { LocalRun } from '../localRunController';
import { elapsedMilliseconds, monotonicNow } from './timing';
import { prepareMemoryExecution } from './processMemory';
import { describeProcessExit } from './exitStatus';
import { isWindows, windowsSystemExecutable } from '../platform/runtime';

type ProcessOptions = {
    input?: string;
    inputFile?: string;
    stdoutFile?: string;
    /** Count and drain output without decoding or retaining its contents. */
    captureOutput?: boolean;
    /** Internal checker reports can use a smaller byte limit. */
    outputLimitBytes?: number;
    timeoutMs?: number;
    run?: LocalRun;
    spawnOptions?: SpawnOptionsWithoutStdio;
    measureMemory?: boolean;
};

const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_FILE_OUTPUT_BYTES = 128 * 1024 * 1024;

export const runProcess = (
    command: string,
    args: string[],
    options: ProcessOptions = {},
): Promise<Run> => {
    const result: Run = {
        stdout: '',
        stderr: '',
        code: null,
        signal: null,
        time: 0,
        timeOut: false,
    };
    if (options.run?.cancelled) {
        return Promise.resolve({ ...result, cancelled: true });
    }
    const begin = monotonicNow();
    const memory = options.measureMemory
        ? prepareMemoryExecution(command, args)
        : undefined;
    return new Promise((resolve) => {
        let inputDescriptor: number | undefined;
        let outputDescriptor: number | undefined;
        try {
            if (options.inputFile !== undefined)
                inputDescriptor = openSync(options.inputFile, 'r');
            if (options.stdoutFile !== undefined)
                outputDescriptor = openSync(options.stdoutFile, 'w', 0o600);
        } catch (error) {
            if (inputDescriptor !== undefined) closeSync(inputDescriptor);
            if (outputDescriptor !== undefined) closeSync(outputDescriptor);
            memory?.finish();
            result.error = `无法打开测试点数据文件：${String(error)}`;
            result.time = elapsedMilliseconds(begin);
            resolve(result);
            return;
        }
        let child;
        try {
            child = spawn(memory?.command ?? command, memory?.args ?? args, {
                ...options.spawnOptions,
                // A separate Unix process group lets Stop own descendants too.
                detached: !isWindows(),
                windowsHide: true,
                stdio: 'pipe',
            });
        } catch (error) {
            if (inputDescriptor !== undefined) closeSync(inputDescriptor);
            if (outputDescriptor !== undefined) closeSync(outputDescriptor);
            memory?.finish();
            if (memory) {
                resolve(
                    runProcess(command, args, {
                        ...options,
                        measureMemory: false,
                    }),
                );
                return;
            }
            result.error = String(error);
            result.time = elapsedMilliseconds(begin);
            resolve(result);
            return;
        }

        const inputStream =
            inputDescriptor === undefined
                ? undefined
                : createReadStream(options.inputFile!, { fd: inputDescriptor });
        const outputStream =
            outputDescriptor === undefined
                ? undefined
                : createWriteStream(options.stdoutFile!, {
                      fd: outputDescriptor,
                  });
        if (outputStream) result.stdoutFile = options.stdoutFile;
        const outputClosed = outputStream
            ? new Promise<void>((done) => outputStream.once('close', done))
            : undefined;

        let closed = false;
        let stopping = false;
        let timeout: NodeJS.Timeout | undefined;
        let escalation: NodeJS.Timeout | undefined;
        let stopDeadline: NodeJS.Timeout | undefined;
        let removeCancelListener = () => {};
        const complete = (code: number | null, signal: string | null) => {
            if (closed) return;
            closed = true;
            clearTimeout(timeout);
            clearTimeout(escalation);
            clearTimeout(stopDeadline);
            removeCancelListener();
            inputStream?.destroy();
            // A spawn failure's code belongs to Node/libuv, not the target.
            result.code = result.error && child.pid === undefined ? null : code;
            result.signal = signal;
            if (result.time === 0) result.time = elapsedMilliseconds(begin);
            const report = memory?.finish();
            result.peakMemoryBytes = report?.peakMemoryBytes;
            if (report?.launchErrorCode !== undefined) {
                result.error = `无法启动程序（Windows 错误 ${report.launchErrorCode}）：${command}`;
                // The helper's own exit status is not a contestant exit code.
                result.code = null;
                result.signal = null;
            }
            const retry = Boolean(
                memory &&
                    (report?.retryWithoutMemory ||
                        (result.error && child.pid === undefined)) &&
                    !result.cancelled &&
                    !result.timeOut &&
                    !result.outputLimitExceeded,
            );
            const settle = () => {
                if (retry) {
                    resolve(
                        runProcess(command, args, {
                            ...options,
                            measureMemory: false,
                        }),
                    );
                } else {
                    result.exitDescription = describeProcessExit(result.code);
                    resolve(result);
                }
            };
            // Checker and editor access start only after the raw file is closed.
            if (outputStream) {
                outputStream.end();
                void outputClosed!.then(settle);
            } else {
                settle();
            }
        };
        const killChild = () => {
            if (closed) return;
            try {
                child.kill('SIGKILL');
            } catch (error) {
                globalThis.logger.error(
                    'Could not terminate the process',
                    error,
                );
            }
        };
        const signalGroup = (signal: NodeJS.Signals) => {
            if (closed || child.pid === undefined) return;
            try {
                process.kill(-child.pid, signal);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
                    result.error = `无法停止进程：${String(error)}`;
                    globalThis.logger.error(result.error);
                }
            }
        };
        const stop = () => {
            if (closed || stopping) return;
            stopping = true;
            clearTimeout(timeout);
            // A failed tree kill or an inherited pipe must not hold judging open.
            stopDeadline = setTimeout(() => {
                killChild();
                result.error ??= '进程终止后输出管道仍未关闭，已停止等待。';
                child.stdin.destroy();
                child.stdout.destroy();
                child.stderr.destroy();
                child.unref();
                complete(result.code, result.signal);
            }, 2000);
            if (isWindows() && child.pid !== undefined) {
                const killTree = () =>
                    execFile(
                        windowsSystemExecutable('taskkill.exe'),
                        ['/pid', String(child.pid), '/t', '/f'],
                        { windowsHide: true, timeout: 1000 },
                        (error) => {
                            if (error && !closed) {
                                globalThis.logger.error(
                                    'Could not terminate the process tree',
                                    error,
                                );
                                killChild();
                            }
                        },
                    );
                if (memory?.stop()) escalation = setTimeout(killTree, 150);
                else killTree();
            } else {
                signalGroup('SIGTERM');
                escalation = setTimeout(() => signalGroup('SIGKILL'), 500);
            }
        };
        const captureOutput = options.captureOutput !== false && !outputStream;
        const outputLimitBytes = options.outputLimitBytes ?? MAX_OUTPUT_BYTES;
        if (captureOutput) {
            child.stdout.setEncoding('utf8');
            child.stderr.setEncoding('utf8');
        }
        let outputBytes = 0;
        let stdoutBytes = 0;
        let stderrBytes = 0;
        const capture = (
            stream: 'stdout' | 'stderr',
            data: string | Buffer,
        ) => {
            if (closed) return;
            const bytes =
                typeof data === 'string'
                    ? Buffer.byteLength(data, 'utf8')
                    : data.length;
            if (stream === 'stderr' && bytes > 0) result.stderrPresent = true;
            if (result.outputLimitExceeded) return;
            const remaining =
                outputLimitBytes - (outputStream ? stderrBytes : outputBytes);
            if (bytes <= remaining) {
                if (captureOutput) result[stream] += data;
                outputBytes += bytes;
                if (stream === 'stderr') stderrBytes += bytes;
                return;
            }
            // Keep only a valid UTF-8 prefix, continuing to drain until shutdown.
            if (captureOutput) {
                result[stream] += new StringDecoder('utf8').write(
                    Buffer.from(data as string, 'utf8').subarray(0, remaining),
                );
            }
            result.outputLimitExceeded = true;
            result.error = outputStream
                ? '程序标准错误超过 4 MiB，已终止运行；仅保留部分输出。'
                : outputLimitBytes === MAX_OUTPUT_BYTES
                  ? '程序输出超过 4 MiB，已终止运行；仅保留部分输出。'
                  : '程序输出超过上限，已终止运行。';
            stop();
        };
        const writeOutput = (bytes: Buffer) => {
            if (bytes.length === 0 || !outputStream || outputStream.destroyed)
                return;
            if (!outputStream.write(bytes)) {
                child.stdout.pause();
                outputStream.once('drain', () => child.stdout.resume());
            }
        };
        if (outputStream) {
            outputStream.on('error', (error) => {
                result.error = `无法保存程序输出：${error.message}`;
                child.stdout.resume();
                stop();
            });
            child.stdout.on('data', (data: Buffer) => {
                if (closed || result.outputLimitExceeded) return;
                const remaining = MAX_FILE_OUTPUT_BYTES - stdoutBytes;
                const kept = data.subarray(0, remaining);
                writeOutput(kept);
                stdoutBytes += kept.length;
                if (data.length > remaining) {
                    result.outputLimitExceeded = true;
                    result.error =
                        '程序输出超过 128 MiB，已终止运行；文件中仅保留部分输出。';
                    stop();
                }
            });
        } else {
            child.stdout.on('data', (data: string | Buffer) =>
                capture('stdout', data),
            );
        }
        child.stderr.on('data', (data: string | Buffer) =>
            capture('stderr', data),
        );
        child.on('error', (error) => {
            if (!closed) result.error = error.message;
        });
        child.stdin.on('error', (error: NodeJS.ErrnoException) => {
            if (closed) return;
            // A program may legitimately exit without consuming the whole input.
            if (
                error.code === 'EPIPE' ||
                error.code === 'EOF' ||
                error.code === 'ERR_STREAM_DESTROYED'
            ) {
                inputStream?.destroy();
                return;
            }
            result.error = `无法写入测试点输入：${error.message}`;
            stop();
        });
        child.on('exit', (code, signal) => {
            if (closed) return;
            result.code = code;
            result.signal = signal;
            result.time = elapsedMilliseconds(begin);
        });
        child.on('close', (code, signal) => {
            if (closed) return;
            // Descendants with closed stdio may outlive the group leader.
            if (stopping && !isWindows()) signalGroup('SIGKILL');
            complete(code, signal);
        });
        removeCancelListener =
            options.run?.onCancel(() => {
                result.cancelled = true;
                stop();
            }) ?? (() => {});
        if (options.timeoutMs !== undefined && !stopping) {
            timeout = setTimeout(() => {
                result.timeOut = true;
                stop();
            }, options.timeoutMs);
        }
        try {
            if (inputStream) {
                inputStream.on('error', (error) => {
                    if (closed) return;
                    result.error = `无法读取测试点输入：${error.message}`;
                    stop();
                });
                inputStream.pipe(child.stdin);
            } else {
                child.stdin.end(options.input ?? '');
            }
        } catch (error) {
            result.error = `无法写入测试点输入：${String(error)}`;
            stop();
        }
    });
};
