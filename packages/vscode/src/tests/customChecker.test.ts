import {
    createTempFiles,
    deleteTempFiles,
    executeCustomChecker,
    getEffectivePythonCommand,
} from '../utils/customChecker';
import * as fs from 'fs';
import * as os from 'os';
import path from 'path';
import { runProcess } from '../utils/runProcess';
import { LocalRun } from '../localRunController';

// Mock dependencies
jest.mock('fs');
jest.mock('os');
jest.mock('../utils/runProcess');
jest.mock('../preferences', () => ({
    getPythonCommand: jest.fn(() => 'python3'),
    getTimeOutPref: jest.fn(() => 3000),
}));

const mockedFs = fs as jest.Mocked<typeof fs>;
const mockedOs = os as jest.Mocked<typeof os>;
const mockedRunProcess = jest.mocked(runProcess);

describe('Custom Checker Utils', () => {
    let sequence = 0;
    beforeEach(() => {
        jest.clearAllMocks();
        mockedOs.tmpdir.mockReturnValue('/tmp');
        mockedFs.mkdtempSync.mockReturnValue(
            path.join('/tmp', `excph-checker-fixture-${sequence++}`),
        );
        mockedFs.openSync
            .mockReset()
            .mockReturnValueOnce(10)
            .mockReturnValue(11);
        mockedFs.chmodSync.mockImplementation(() => {});
        mockedFs.closeSync.mockImplementation(() => {});
        mockedFs.rmdirSync.mockImplementation(() => {});
        mockedFs.writeFileSync.mockImplementation(() => {});
        mockedFs.unlinkSync.mockImplementation(() => {});
        globalThis.logger = {
            log: jest.fn(),
            error: jest.fn(),
        };
    });

    describe('createTempFiles', () => {
        it('creates exclusive private files inside a private directory', () => {
            mockedOs.tmpdir.mockReturnValue('/tmp');
            mockedFs.writeFileSync.mockImplementation(() => {});

            const { inputPath, outputPath } = createTempFiles(
                'input',
                'output',
            );

            expect(path.basename(inputPath)).toBe('input.in');
            expect(path.basename(outputPath)).toBe('output.out');
            expect(path.dirname(inputPath)).toBe(path.dirname(outputPath));
            expect(mockedFs.mkdtempSync).toHaveBeenCalledWith(
                path.join('/tmp', 'excph-checker-'),
            );
            expect(mockedFs.chmodSync).toHaveBeenCalledWith(
                path.dirname(inputPath),
                0o700,
            );
            expect(mockedFs.openSync).toHaveBeenCalledWith(
                inputPath,
                'wx',
                0o600,
            );
            expect(mockedFs.openSync).toHaveBeenCalledWith(
                outputPath,
                'wx',
                0o600,
            );
            expect(mockedFs.writeFileSync).toHaveBeenCalledTimes(2);
            expect(mockedFs.writeFileSync).toHaveBeenCalledWith(10, 'input');
            expect(mockedFs.writeFileSync).toHaveBeenCalledWith(11, 'output');
            expect(mockedFs.closeSync).toHaveBeenCalledTimes(2);
        });

        it('removes a partial input file when creating the output fails', () => {
            mockedOs.tmpdir.mockReturnValue('/tmp');
            mockedFs.existsSync.mockReturnValue(true);
            mockedFs.unlinkSync.mockImplementation(() => {});
            mockedFs.writeFileSync.mockImplementationOnce(() => {});
            mockedFs.writeFileSync.mockImplementationOnce(() => {
                throw new Error('disk full');
            });
            expect(() => createTempFiles('input', 'output')).toThrow(
                'disk full',
            );
            expect(mockedFs.unlinkSync).toHaveBeenCalled();
            expect(mockedFs.closeSync).toHaveBeenCalledTimes(2);
            expect(mockedFs.rmdirSync).toHaveBeenCalled();
        });

        it('does not delete a file rejected by exclusive creation', () => {
            mockedFs.existsSync.mockReturnValue(true);
            mockedFs.openSync.mockReset().mockImplementationOnce(() => {
                throw Object.assign(new Error('exists'), { code: 'EEXIST' });
            });
            expect(() => createTempFiles('input', 'output')).toThrow('exists');
            expect(mockedFs.unlinkSync).not.toHaveBeenCalled();
        });
    });

    describe('deleteTempFiles', () => {
        it('should delete files if they exist', () => {
            mockedFs.existsSync.mockReturnValue(true);
            mockedFs.unlinkSync.mockImplementation(() => {});

            const { inputPath, outputPath } = createTempFiles('in', 'out');
            deleteTempFiles(inputPath, outputPath);

            expect(mockedFs.unlinkSync).toHaveBeenCalledTimes(2);
            expect(mockedFs.unlinkSync).toHaveBeenCalledWith(inputPath);
            expect(mockedFs.unlinkSync).toHaveBeenCalledWith(outputPath);
            expect(mockedFs.rmdirSync).toHaveBeenCalledWith(
                path.dirname(inputPath),
            );
        });

        it('should not delete files if they do not exist', () => {
            mockedFs.existsSync.mockReturnValue(false);

            const { inputPath, outputPath } = createTempFiles('in', 'out');
            deleteTempFiles(inputPath, outputPath);

            expect(mockedFs.unlinkSync).not.toHaveBeenCalled();
        });

        it('should log error if deletion fails', () => {
            mockedFs.existsSync.mockReturnValue(true);
            mockedFs.unlinkSync.mockImplementation(() => {
                throw new Error('fail');
            });

            const { inputPath, outputPath } = createTempFiles('in', 'out');
            deleteTempFiles(inputPath, outputPath);

            expect(globalThis.logger.error).toHaveBeenCalled();
        });

        it('never deletes unowned files or directories', () => {
            mockedFs.existsSync.mockReturnValue(true);
            deleteTempFiles('/borrowed/input.in', '/borrowed/output.out');
            expect(mockedFs.unlinkSync).not.toHaveBeenCalled();
            expect(mockedFs.rmdirSync).not.toHaveBeenCalled();
        });
    });

    describe('getEffectivePythonCommand', () => {
        it('should return python on win32 if preference is python3', () => {
            mockedOs.platform.mockReturnValue('win32');
            const cmd = getEffectivePythonCommand();
            expect(cmd).toBe('python');
        });

        it('should return python3 on linux if preference is python3', () => {
            mockedOs.platform.mockReturnValue('linux');
            const cmd = getEffectivePythonCommand();
            expect(cmd).toBe('python3');
        });
    });

    describe('executeCustomChecker', () => {
        beforeEach(() => {
            mockedRunProcess.mockResolvedValue({
                stdout: 'passed',
                stderr: '',
                code: 0,
                signal: null,
                time: 10,
                timeOut: false,
            });
            mockedOs.platform.mockReturnValue('linux');
            mockedOs.tmpdir.mockReturnValue('/tmp');
            mockedFs.writeFileSync.mockImplementation(() => {});
            mockedFs.existsSync.mockReturnValue(true);
            mockedFs.unlinkSync.mockImplementation(() => {});
        });

        it('should execute successfully and cleanup', async () => {
            const run = new LocalRun('main.cpp');
            const resultPromise = executeCustomChecker(
                'checker.py',
                'in',
                'out',
                run,
            );

            expect(mockedRunProcess).toHaveBeenCalledWith(
                'python3',
                expect.any(Array),
                expect.objectContaining({
                    timeoutMs: 3000,
                    run,
                    captureOutput: true,
                }),
            );

            const result = await resultPromise;

            expect(result.code).toBe(0);
            expect(result.stdout).toBe('passed');
            expect(mockedFs.unlinkSync).toHaveBeenCalledTimes(2);
        });

        it('passes borrowed file paths without decoding, rewriting or deleting them', async () => {
            const result = await executeCustomChecker(
                'checker.py',
                '',
                '',
                undefined,
                {
                    inputFile: '/owned/7.in',
                    outputFile: '/results/actual.out',
                },
            );
            expect(result.code).toBe(0);
            expect(mockedRunProcess).toHaveBeenCalledWith(
                'python3',
                ['checker.py', '/owned/7.in', '/results/actual.out'],
                expect.objectContaining({ captureOutput: false }),
            );
            expect(mockedFs.writeFileSync).not.toHaveBeenCalled();
            expect(mockedFs.unlinkSync).not.toHaveBeenCalled();
        });

        it('cleans only checker-owned files when one field is borrowed', async () => {
            await executeCustomChecker(
                'checker.py',
                'inline input',
                '',
                undefined,
                {
                    outputFile: '/results/actual.out',
                },
            );
            expect(mockedFs.unlinkSync).toHaveBeenCalledTimes(2);
            expect(mockedFs.unlinkSync).not.toHaveBeenCalledWith(
                '/results/actual.out',
            );
            expect(mockedRunProcess).toHaveBeenCalledWith(
                'python3',
                expect.any(Array),
                expect.objectContaining({ captureOutput: false }),
            );
        });

        it('should handle errors and cleanup', async () => {
            mockedRunProcess.mockResolvedValueOnce({
                stdout: '',
                stderr: '',
                code: 1,
                signal: null,
                time: 0,
                timeOut: false,
                error: 'spawn failed',
            });
            const resultPromise = executeCustomChecker(
                'checker.py',
                'in',
                'out',
            );

            const result = await resultPromise;

            expect(result.code).toBe(1);
            expect(result.error).toBe('spawn failed');
            expect(mockedFs.unlinkSync).toHaveBeenCalledTimes(2);
        });

        it('cleans temporary files on an unexpected runner rejection', async () => {
            mockedRunProcess.mockRejectedValueOnce(new Error('unexpected'));
            await expect(
                executeCustomChecker('checker.py', 'in', 'out'),
            ).rejects.toThrow('unexpected');
            expect(mockedFs.unlinkSync).toHaveBeenCalledTimes(2);
        });

        it('preserves timeout independently of contestant execution', async () => {
            mockedRunProcess.mockResolvedValueOnce({
                stdout: '',
                stderr: '',
                code: null,
                signal: 'SIGTERM',
                time: 3000,
                timeOut: true,
            });
            expect(
                await executeCustomChecker('checker.py', 'in', 'out'),
            ).toMatchObject({ timeOut: true, signal: 'SIGTERM' });
            expect(mockedFs.unlinkSync).toHaveBeenCalledTimes(2);
        });
    });
});
