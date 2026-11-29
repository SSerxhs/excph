import path from 'path';
import fs from 'fs';
import {
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
    existsSync,
} from 'fs';
import { tmpdir } from 'os';
import { getSaveLocationPref } from '../preferences';
import {
    getProblem,
    getProbSaveLocation,
    getTestcaseDataDirectory,
    deleteStoredProblem,
    readTestcaseField,
    retainPendingTestcaseFile,
    resolveTestcaseFieldPath,
    saveProblem,
    TESTCASE_INLINE_LIMIT_BYTES,
} from '../parser';
import type { Problem } from '../types';

jest.mock('../preferences', () => ({ getSaveLocationPref: jest.fn() }));

const fixture = (srcPath: string): Problem => ({
    name: 'storage',
    url: srcPath,
    interactive: false,
    memoryLimit: 256,
    timeLimit: 1000,
    group: 'local',
    srcPath,
    tests: [{ id: 7, input: '1\n', output: '2\n' }],
});

describe('Problem testcase storage', () => {
    let directory: string;
    let source: string;
    beforeEach(() => {
        directory = mkdtempSync(path.join(tmpdir(), 'excph-storage-'));
        source = path.join(directory, 'main.cpp');
        writeFileSync(source, 'int main(){}');
        jest.mocked(getSaveLocationPref).mockReturnValue(directory);
        globalThis.logger = { log: jest.fn(), warn: jest.fn() };
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    const legacyCache = () => `${getProbSaveLocation(source)}.data`;
    const prepareLegacyCache = () => {
        const problem = fixture(source);
        const rawInput = Buffer.from([0xef, 0xbb, 0xbf, 0xff, 0, 0x0d, 0x0a]);
        const rawOutput = Buffer.from([0xc3, 0x28, 0x00, 0xfe]);
        problem.tests[0] = { id: 7, input: '', output: '', storage: 'file' };
        saveProblem(
            source,
            problem,
            new Map([[7, { input: rawInput, output: rawOutput }]]),
        );
        const loaded = getProblem(source)!;
        const legacyDirectory = legacyCache();
        fs.renameSync(getTestcaseDataDirectory(source), legacyDirectory);
        const oldSnapshot: Problem = {
            ...loaded,
            tests: loaded.tests.map((test) => ({
                ...test,
                inputFile: path.join(
                    legacyDirectory,
                    path.basename(test.inputFile!),
                ),
                outputFile: path.join(
                    legacyDirectory,
                    path.basename(test.outputFile!),
                ),
            })),
        };
        return { oldSnapshot, rawInput, rawOutput, legacyDirectory };
    };

    test('cache directory names stay short even for long source filenames', () => {
        source = path.join(directory, `${'long_source_name_'.repeat(8)}.cpp`);
        writeFileSync(source, 'int main(){}');
        const dataDirectory = getTestcaseDataDirectory(source);
        expect(path.dirname(dataDirectory)).toBe(
            path.dirname(getProbSaveLocation(source)),
        );
        expect(path.basename(dataDirectory)).toMatch(
            /^[a-f\d]{16}\.prob\.data$/,
        );
        expect(path.basename(dataDirectory)).toHaveLength(26);
        expect(dataDirectory.length).toBeLessThan(legacyCache().length);
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        expect(getProblem(source)?.tests[0].inputFile).toBe(
            path.join(dataDirectory, '7.in'),
        );
    });

    test('loading a legacy cache moves its original bytes without reading bodies or changing metadata', () => {
        const { rawInput, rawOutput, legacyDirectory } = prepareLegacyCache();
        const metadata = readFileSync(getProbSaveLocation(source));
        const dataDirectory = getTestcaseDataDirectory(source);
        const read = jest.spyOn(fs, 'readFileSync');
        let loaded!: Problem;
        try {
            loaded = getProblem(source)!;
            expect(
                read.mock.calls.some(
                    ([file]) =>
                        String(file).startsWith(
                            `${legacyDirectory}${path.sep}`,
                        ) ||
                        String(file).startsWith(`${dataDirectory}${path.sep}`),
                ),
            ).toBe(false);
        } finally {
            read.mockRestore();
        }
        expect(existsSync(legacyDirectory)).toBe(false);
        expect(loaded.tests[0]).toEqual({
            id: 7,
            input: '',
            output: '',
            storage: 'file',
            inputFile: path.join(dataDirectory, '7.in'),
            outputFile: path.join(dataDirectory, '7.out'),
        });
        expect(readFileSync(loaded.tests[0].inputFile!)).toEqual(rawInput);
        expect(readFileSync(loaded.tests[0].outputFile!)).toEqual(rawOutput);
        expect(readFileSync(getProbSaveLocation(source))).toEqual(metadata);
        expect(getProblem(source)).toEqual(loaded);
    });

    test.each(['save', 'resolve'] as const)(
        'old runtime absolute paths remain usable when %s triggers cache migration',
        (operation) => {
            const { oldSnapshot, rawInput, rawOutput, legacyDirectory } =
                prepareLegacyCache();
            const read = jest.spyOn(fs, 'readFileSync');
            try {
                if (operation === 'save') saveProblem(source, oldSnapshot);
                else
                    expect(
                        resolveTestcaseFieldPath(
                            source,
                            oldSnapshot.tests[0],
                            'input',
                        ),
                    ).toBe(path.join(getTestcaseDataDirectory(source), '7.in'));
                expect(
                    read.mock.calls.some(
                        ([file]) =>
                            String(file).startsWith(
                                `${legacyDirectory}${path.sep}`,
                            ) ||
                            String(file).startsWith(
                                `${getTestcaseDataDirectory(source)}${
                                    path.sep
                                }`,
                            ),
                    ),
                ).toBe(false);
            } finally {
                read.mockRestore();
            }
            expect(existsSync(legacyDirectory)).toBe(false);
            expect(
                readTestcaseField(source, oldSnapshot.tests[0], 'input'),
            ).toEqual(rawInput);
            expect(
                readTestcaseField(source, oldSnapshot.tests[0], 'output'),
            ).toEqual(rawOutput);
        },
    );

    test('an existing short cache is never overwritten or merged with the legacy cache', () => {
        const { oldSnapshot, rawInput, legacyDirectory } = prepareLegacyCache();
        const metadataPath = getProbSaveLocation(source);
        const metadata = readFileSync(metadataPath);
        const dataDirectory = getTestcaseDataDirectory(source);
        fs.mkdirSync(dataDirectory);
        const existing = path.join(dataDirectory, '7.in');
        writeFileSync(existing, 'unrelated existing cache');
        const rename = jest.spyOn(fs, 'renameSync');
        try {
            expect(getProblem(source)).toBeNull();
            expect(() => saveProblem(source, oldSnapshot)).toThrow('同时存在');
            expect(() => deleteStoredProblem(source)).toThrow('同时存在');
            expect(rename).not.toHaveBeenCalled();
        } finally {
            rename.mockRestore();
        }
        expect(readFileSync(metadataPath)).toEqual(metadata);
        expect(readFileSync(path.join(legacyDirectory, '7.in'))).toEqual(
            rawInput,
        );
        expect(readFileSync(existing, 'utf8')).toBe('unrelated existing cache');
    });

    test('a missing legacy reference stops directory migration and preserves metadata', () => {
        const { rawOutput, legacyDirectory } = prepareLegacyCache();
        const metadata = readFileSync(getProbSaveLocation(source));
        rmSync(path.join(legacyDirectory, '7.in'));
        expect(getProblem(source)).toBeNull();
        expect(existsSync(legacyDirectory)).toBe(true);
        expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
        expect(readFileSync(path.join(legacyDirectory, '7.out'))).toEqual(
            rawOutput,
        );
        expect(readFileSync(getProbSaveLocation(source))).toEqual(metadata);
    });

    test('a failed directory rename keeps the old cache and metadata intact', () => {
        const { rawInput, rawOutput, legacyDirectory } = prepareLegacyCache();
        const metadata = readFileSync(getProbSaveLocation(source));
        const rename = fs.renameSync;
        const failedRename = jest
            .spyOn(fs, 'renameSync')
            .mockImplementation((from, to) => {
                if (String(from) === legacyDirectory)
                    throw new Error('cache migration rename failed');
                return rename(from, to);
            });
        try {
            expect(getProblem(source)).toBeNull();
        } finally {
            failedRename.mockRestore();
        }
        expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
        expect(readFileSync(path.join(legacyDirectory, '7.in'))).toEqual(
            rawInput,
        );
        expect(readFileSync(path.join(legacyDirectory, '7.out'))).toEqual(
            rawOutput,
        );
        expect(readFileSync(getProbSaveLocation(source))).toEqual(metadata);
    });

    test('legacy directory and nested links cannot move or delete their external targets', () => {
        const { legacyDirectory } = prepareLegacyCache();
        const targetDirectory = path.join(directory, 'external-target');
        fs.mkdirSync(targetDirectory);
        const targetFile = path.join(targetDirectory, 'private.txt');
        writeFileSync(targetFile, 'private target bytes');
        fs.symlinkSync(
            targetDirectory,
            path.join(legacyDirectory, 'linked-child'),
            process.platform === 'win32' ? 'junction' : 'dir',
        );
        expect(getProblem(source)).toBeNull();
        expect(() => deleteStoredProblem(source)).toThrow('链接');
        expect(readFileSync(targetFile, 'utf8')).toBe('private target bytes');
        expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
        const metadata = readFileSync(getProbSaveLocation(source));
        expect(path.dirname(legacyDirectory)).toBe(directory);
        rmSync(legacyDirectory, { recursive: true });
        fs.symlinkSync(
            targetDirectory,
            legacyDirectory,
            process.platform === 'win32' ? 'junction' : 'dir',
        );
        expect(getProblem(source)).toBeNull();
        expect(() => deleteStoredProblem(source)).toThrow('链接');
        expect(readFileSync(getProbSaveLocation(source))).toEqual(metadata);
        expect(readFileSync(targetFile, 'utf8')).toBe('private target bytes');
    });

    test('a retained legacy file delays directory migration until the import releases it', () => {
        const { legacyDirectory } = prepareLegacyCache();
        const release = retainPendingTestcaseFile(
            legacyDirectory,
            path.join(legacyDirectory, '7.in'),
        );
        try {
            expect(getProblem(source)).toBeNull();
            expect(existsSync(legacyDirectory)).toBe(true);
            expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
        } finally {
            release();
        }
        expect(getProblem(source)?.tests[0].inputFile).toBe(
            path.join(getTestcaseDataDirectory(source), '7.in'),
        );
    });

    test.each(['legacy', 'short'] as const)(
        'deleting %s cache storage touches only paths derived from that source',
        (storage) => {
            const { legacyDirectory } = prepareLegacyCache();
            if (storage === 'short') getProblem(source);
            const unrelatedDirectory = path.join(
                directory,
                'unrelated.prob.data',
            );
            fs.mkdirSync(unrelatedDirectory);
            const unrelatedFile = path.join(unrelatedDirectory, '7.in');
            writeFileSync(unrelatedFile, 'unrelated data');
            deleteStoredProblem(source);
            expect(existsSync(getProbSaveLocation(source))).toBe(false);
            expect(existsSync(legacyDirectory)).toBe(false);
            expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
            expect(readFileSync(unrelatedFile, 'utf8')).toBe('unrelated data');
            expect(readFileSync(source, 'utf8')).toBe('int main(){}');
        },
    );

    test('replacement cache filenames use at most 20 decimal digits', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        saveProblem(source, {
            ...problem,
            tests: [
                {
                    id: 7,
                    input: 'changed input',
                    output: 'changed output',
                    storage: 'file',
                },
            ],
        });
        const loaded = getProblem(source)!;
        expect(path.basename(loaded.tests[0].inputFile!)).toMatch(
            /^\d{1,20}\.in$/,
        );
        expect(path.basename(loaded.tests[0].outputFile!)).toMatch(
            /^\d{1,20}\.out$/,
        );
        expect(readFileSync(loaded.tests[0].inputFile!, 'utf8')).toBe(
            'changed input',
        );
        expect(readFileSync(loaded.tests[0].outputFile!, 'utf8')).toBe(
            'changed output',
        );
    });

    test('small cases stay inline and round-trip', () => {
        const problem = fixture(source);
        problem.localTimeLimitMs = 750;
        saveProblem(source, problem);
        const stored = JSON.parse(
            readFileSync(getProbSaveLocation(source), 'utf8'),
        );
        expect(stored.tests[0]).toMatchObject({ input: '1\n', output: '2\n' });
        expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
        expect(getProblem(source)?.localTimeLimitMs).toBe(750);
        expect(getProblem(source)?.tests).toEqual([
            { ...problem.tests[0], storage: 'inline' },
        ]);
    });

    test('uncommitted cache copies survive unrelated saves until each pending file is released', () => {
        const problem = fixture(source);
        saveProblem(source, problem);
        const dataDirectory = getTestcaseDataDirectory(source);
        fs.mkdirSync(dataDirectory);
        const inputFile = path.join(dataDirectory, '91.in');
        const outputFile = path.join(dataDirectory, '91.out');
        const inputBytes = Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0xff]);
        const outputBytes = Buffer.from('pending output\r\n');
        writeFileSync(inputFile, inputBytes);
        writeFileSync(outputFile, outputBytes);
        const releaseInput = retainPendingTestcaseFile(
            dataDirectory,
            inputFile,
        );
        const releaseOutput = retainPendingTestcaseFile(
            dataDirectory,
            outputFile,
        );
        const read = jest.spyOn(fs, 'readFileSync');
        try {
            saveProblem(source, problem);
            expect(fs.readdirSync(dataDirectory).sort()).toEqual([
                '91.in',
                '91.out',
            ]);
            expect(getProblem(source)?.tests[0]).toEqual({
                ...problem.tests[0],
                storage: 'inline',
            });
            expect(
                read.mock.calls.some(([file]) =>
                    [inputFile, outputFile].includes(String(file)),
                ),
            ).toBe(false);
            expect(readFileSync(inputFile)).toEqual(inputBytes);
            expect(readFileSync(outputFile)).toEqual(outputBytes);
            releaseInput();
            releaseInput();
            saveProblem(source, problem);
            expect(existsSync(inputFile)).toBe(false);
            expect(existsSync(outputFile)).toBe(true);
            releaseOutput();
            saveProblem(source, problem);
            expect(existsSync(dataDirectory)).toBe(false);
        } finally {
            read.mockRestore();
            releaseInput();
            releaseOutput();
        }
    });

    test('pending retention rejects missing data and files from another cache', () => {
        const dataDirectory = getTestcaseDataDirectory(source);
        fs.mkdirSync(dataDirectory);
        expect(() =>
            retainPendingTestcaseFile(
                dataDirectory,
                path.join(dataDirectory, '91.in'),
            ),
        ).toThrow('不存在');
        const otherDirectory = path.join(directory, 'other-owned-cache');
        fs.mkdirSync(otherDirectory);
        const otherFile = path.join(otherDirectory, '91.in');
        writeFileSync(otherFile, 'other data');
        expect(() =>
            retainPendingTestcaseFile(dataDirectory, otherFile),
        ).toThrow('不属于当前题目');
        expect(readFileSync(otherFile, 'utf8')).toBe('other data');
    });

    test('requested and oversized cases are stored in owned files', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        problem.tests.push({
            id: 8,
            input: 'x'.repeat(TESTCASE_INLINE_LIMIT_BYTES + 1),
            output: 'large',
        });
        saveProblem(source, problem);
        const stored = JSON.parse(
            readFileSync(getProbSaveLocation(source), 'utf8'),
        );
        expect(stored.tests[0]).toMatchObject({
            inputFile: '7.in',
            outputFile: '7.out',
        });
        expect(stored.tests[0].input).toBeUndefined();
        expect(stored.tests[1].storage).toBe('file');
        expect(getProblem(source)?.tests).toEqual([
            {
                id: 7,
                input: '',
                output: '',
                inputFile: path.join(getTestcaseDataDirectory(source), '7.in'),
                outputFile: path.join(
                    getTestcaseDataDirectory(source),
                    '7.out',
                ),
                storage: 'file',
            },
            {
                id: 8,
                input: '',
                output: '',
                inputFile: path.join(getTestcaseDataDirectory(source), '8.in'),
                outputFile: path.join(
                    getTestcaseDataDirectory(source),
                    '8.out',
                ),
                storage: 'file',
            },
        ]);
    });

    test('legacy file mode without paths migrates both bodies before returning the problem', () => {
        const problem = fixture(source);
        problem.tests[0] = {
            id: 7,
            input: '\uFEFF1\r\n\0',
            output: '答案\r\n',
            storage: 'file',
            sampleGroups: {
                output: { text: '答案\r\n', groups: [0] },
            },
        };
        writeFileSync(getProbSaveLocation(source), JSON.stringify(problem));
        const loaded = getProblem(source)!;
        expect(loaded.tests[0]).toEqual({
            id: 7,
            input: '',
            output: '',
            storage: 'file',
            inputFile: path.join(getTestcaseDataDirectory(source), '7.in'),
            outputFile: path.join(getTestcaseDataDirectory(source), '7.out'),
        });
        expect(readFileSync(loaded.tests[0].inputFile!)).toEqual(
            Buffer.from(problem.tests[0].input, 'utf8'),
        );
        expect(readFileSync(loaded.tests[0].outputFile!)).toEqual(
            Buffer.from(problem.tests[0].output, 'utf8'),
        );
        const stored = JSON.parse(
            readFileSync(getProbSaveLocation(source), 'utf8'),
        ).tests[0];
        expect(stored.input).toBeUndefined();
        expect(stored.output).toBeUndefined();
        expect(stored.sampleGroups).toBeUndefined();
    });

    test.each(['input', 'output'] as const)(
        'legacy oversized inline %s is migrated by byte size on its first load',
        (field) => {
            const problem = fixture(source);
            problem.tests[0][field] = '汉'.repeat(
                Math.floor(TESTCASE_INLINE_LIMIT_BYTES / 3) + 1,
            );
            problem.tests.push({ id: 8, input: 'small', output: 'sample' });
            writeFileSync(getProbSaveLocation(source), JSON.stringify(problem));
            const loaded = getProblem(source)!;
            expect(loaded.tests[0]).toMatchObject({
                input: '',
                output: '',
                storage: 'file',
            });
            expect(readFileSync(loaded.tests[0].inputFile!)).toEqual(
                Buffer.from(problem.tests[0].input),
            );
            expect(readFileSync(loaded.tests[0].outputFile!)).toEqual(
                Buffer.from(problem.tests[0].output),
            );
            expect(loaded.tests[1]).toEqual({
                ...problem.tests[1],
                storage: 'inline',
            });
            const read = jest.spyOn(fs, 'readFileSync');
            const write = jest.spyOn(fs, 'writeFileSync');
            try {
                expect(getProblem(source)).toEqual(loaded);
                expect(write).not.toHaveBeenCalled();
                expect(
                    read.mock.calls.some(([file]) =>
                        String(file).startsWith(
                            `${getTestcaseDataDirectory(source)}${path.sep}`,
                        ),
                    ),
                ).toBe(false);
            } finally {
                read.mockRestore();
                write.mockRestore();
            }
        },
    );

    test.each(['inline', 'file', undefined] as const)(
        'mixed legacy storage (%s) keeps existing raw bytes and externalizes its inline side',
        (storage) => {
            const dataDirectory = getTestcaseDataDirectory(source);
            fs.mkdirSync(dataDirectory);
            const inputFile = path.join(dataDirectory, '7.in');
            const rawInput = Buffer.from([
                0xef, 0xbb, 0xbf, 0x31, 0x0d, 0x0a, 0xc3, 0x28, 0x00,
            ]);
            writeFileSync(inputFile, rawInput);
            const stored = {
                ...fixture(source),
                tests: [
                    {
                        id: 7,
                        storage,
                        inputFile: '7.in',
                        input: 'stale copied input',
                        output: '\uFEFF答案\r\n\0',
                        sampleGroups: {
                            input: { text: 'stale copied input', groups: [0] },
                        },
                    },
                ],
            };
            writeFileSync(getProbSaveLocation(source), JSON.stringify(stored));
            const read = jest.spyOn(fs, 'readFileSync');
            let loaded!: Problem;
            try {
                loaded = getProblem(source)!;
                expect(loaded.tests[0]).toEqual({
                    id: 7,
                    input: '',
                    output: '',
                    storage: 'file',
                    inputFile,
                    outputFile: path.join(dataDirectory, '7.out'),
                });
                expect(
                    read.mock.calls.some(
                        ([file]) => String(file) === inputFile,
                    ),
                ).toBe(false);
            } finally {
                read.mockRestore();
            }
            expect(readFileSync(inputFile)).toEqual(rawInput);
            expect(readFileSync(loaded.tests[0].outputFile!)).toEqual(
                Buffer.from(stored.tests[0].output),
            );
        },
    );

    test('a missing legacy cache prevents all migration before metadata or data is written', () => {
        const stored = {
            ...fixture(source),
            tests: [
                {
                    id: 7,
                    input: 'pending input',
                    output: 'pending output',
                    storage: 'file',
                },
                { id: 8, inputFile: '8.in', output: 'legacy inline side' },
            ],
        };
        const metadataPath = getProbSaveLocation(source);
        writeFileSync(metadataPath, JSON.stringify(stored));
        const before = readFileSync(metadataPath);
        const write = jest.spyOn(fs, 'writeFileSync');
        try {
            expect(getProblem(source)).toBeNull();
            expect(write).not.toHaveBeenCalled();
        } finally {
            write.mockRestore();
        }
        expect(readFileSync(metadataPath)).toEqual(before);
        expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
    });

    test('a failed legacy migration keeps the original metadata and removes newly copied data', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        const metadataPath = getProbSaveLocation(source);
        writeFileSync(metadataPath, JSON.stringify(problem));
        const before = readFileSync(metadataPath);
        const rename = fs.renameSync;
        const failedCommit = jest
            .spyOn(fs, 'renameSync')
            .mockImplementation((from, to) => {
                if (String(to) === metadataPath)
                    throw new Error('legacy metadata commit failed');
                return rename(from, to);
            });
        try {
            expect(getProblem(source)).toBeNull();
        } finally {
            failedCommit.mockRestore();
        }
        expect(readFileSync(metadataPath)).toEqual(before);
        expect(fs.readdirSync(getTestcaseDataDirectory(source))).toEqual([]);
        expect(
            fs.readdirSync(directory).some((file) => file.endsWith('.tmp')),
        ).toBe(false);
        expect(getProblem(source)?.tests[0]).toMatchObject({
            input: '',
            output: '',
            storage: 'file',
        });
    });

    test('imported raw bytes survive path-only reloads and saves without reading cache contents', () => {
        const originalInput = path.join(directory, 'original-case.in');
        const originalOutput = path.join(directory, 'original-case.out');
        const rawInput = Buffer.concat([
            Buffer.from([0xef, 0xbb, 0xbf]),
            Buffer.from('1\r\n'),
            Buffer.from([0xc3, 0x28, 0x00]),
        ]);
        const rawOutput = Buffer.concat([
            Buffer.from([0xef, 0xbb, 0xbf]),
            Buffer.from('2\r\n'),
            Buffer.from([0xff]),
        ]);
        writeFileSync(originalInput, rawInput);
        writeFileSync(originalOutput, rawOutput);
        const importedData = new Map([
            [
                7,
                {
                    input: readFileSync(originalInput),
                    output: readFileSync(originalOutput),
                },
            ],
        ]);
        const problem = fixture(source);
        problem.tests[0] = {
            id: 7,
            input: '',
            output: '',
            storage: 'file',
        };
        const storedTest = () =>
            JSON.parse(readFileSync(getProbSaveLocation(source), 'utf8'))
                .tests[0];
        const cachedBytes = (field: 'inputFile' | 'outputFile') =>
            readFileSync(
                path.join(
                    getTestcaseDataDirectory(source),
                    storedTest()[field],
                ),
            );

        saveProblem(source, problem, importedData);
        expect(storedTest()).toMatchObject({ id: 7, storage: 'file' });
        expect(storedTest().input).toBeUndefined();
        expect(storedTest().output).toBeUndefined();
        expect(cachedBytes('inputFile')).toEqual(rawInput);
        expect(cachedBytes('outputFile')).toEqual(rawOutput);

        rmSync(originalInput);
        rmSync(originalOutput);
        const read = jest.spyOn(fs, 'readFileSync');
        let reloaded!: Problem;
        try {
            reloaded = getProblem(source)!;
            expect(reloaded.tests[0]).toMatchObject({
                input: '',
                output: '',
                inputFile: path.join(getTestcaseDataDirectory(source), '7.in'),
                outputFile: path.join(
                    getTestcaseDataDirectory(source),
                    '7.out',
                ),
            });
            saveProblem(source, reloaded);
            const legacyProblem = {
                ...reloaded,
                tests: [
                    { id: 7, input: '', output: '', storage: 'file' as const },
                ],
            };
            expect(
                resolveTestcaseFieldPath(
                    source,
                    legacyProblem.tests[0],
                    'input',
                ),
            ).toBe(reloaded.tests[0].inputFile);
            saveProblem(source, legacyProblem);
            expect(
                read.mock.calls.some(
                    ([file]) =>
                        path.dirname(String(file)) ===
                        getTestcaseDataDirectory(source),
                ),
            ).toBe(false);
        } finally {
            read.mockRestore();
        }
        expect(cachedBytes('inputFile')).toEqual(rawInput);
        expect(cachedBytes('outputFile')).toEqual(rawOutput);

        reloaded!.tests[0].input = 'text must not replace a file';
        saveProblem(source, reloaded);
        expect(cachedBytes('inputFile')).toEqual(rawInput);
        expect(readTestcaseField(source, reloaded.tests[0], 'input')).toEqual(
            rawInput,
        );
        expect(readTestcaseField(source, reloaded.tests[0], 'output')).toEqual(
            rawOutput,
        );
        writeFileSync(reloaded.tests[0].inputFile!, 'edited input\n');
        expect(readTestcaseField(source, reloaded.tests[0], 'input')).toEqual(
            Buffer.from('edited input\n'),
        );
        expect(cachedBytes('outputFile')).toEqual(rawOutput);
        expect(getProblem(source)?.tests[0]).toMatchObject({
            input: '',
            output: '',
            storage: 'file',
        });
    });

    test('switching back to inline removes obsolete external files', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        problem.tests[0].storage = 'inline';
        saveProblem(source, problem);
        expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
        expect(getProblem(source)?.tests[0].input).toBe('1\n');
    });

    test('rejects a stale imported buffer before changing stored metadata or creating data files', () => {
        const problem = fixture(source);
        saveProblem(source, problem);
        const before = readFileSync(getProbSaveLocation(source));
        expect(() =>
            saveProblem(
                source,
                problem,
                new Map([
                    [
                        7,
                        {
                            input: Buffer.from('stale input'),
                            output: Buffer.from('2\n'),
                        },
                    ],
                ]),
            ),
        ).toThrow('导入的数据与测试点内容不一致');
        expect(readFileSync(getProbSaveLocation(source))).toEqual(before);
        expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
    });

    test("an output write failure keeps previous metadata and removes this import's new input copy", () => {
        const problem = fixture(source);
        saveProblem(source, problem);
        const before = readFileSync(getProbSaveLocation(source));
        problem.tests.push({
            id: 8,
            input: '3\n',
            output: '4\n',
            storage: 'file',
        });
        const write = fs.writeFileSync;
        const failingWrite = jest
            .spyOn(fs, 'writeFileSync')
            .mockImplementation((file, data, options) => {
                if (String(file).endsWith(`${path.sep}8.out`))
                    throw new Error('copy failed');
                return write(file, data, options);
            });
        try {
            expect(() =>
                saveProblem(
                    source,
                    problem,
                    new Map([
                        [
                            8,
                            {
                                input: Buffer.from('3\n'),
                                output: Buffer.from('4\n'),
                            },
                        ],
                    ]),
                ),
            ).toThrow('copy failed');
        } finally {
            failingWrite.mockRestore();
        }
        expect(readFileSync(getProbSaveLocation(source))).toEqual(before);
        expect(
            existsSync(path.join(getTestcaseDataDirectory(source), '8.in')),
        ).toBe(false);
        expect(getProblem(source)?.tests).toHaveLength(1);
    });

    test('a metadata commit failure preserves existing raw cache bytes and removes replacement files', () => {
        const rawInput = Buffer.from([
            0xef, 0xbb, 0xbf, 0x31, 0x0d, 0x0a, 0xff,
        ]);
        const rawOutput = Buffer.from([0x32, 0x0d, 0x0a, 0xc3, 0x28]);
        const problem = fixture(source);
        problem.tests[0] = {
            id: 7,
            input: rawInput.toString('utf8'),
            output: rawOutput.toString('utf8'),
            storage: 'file',
        };
        saveProblem(
            source,
            problem,
            new Map([[7, { input: rawInput, output: rawOutput }]]),
        );
        const metadataPath = getProbSaveLocation(source);
        const before = readFileSync(metadataPath);
        const dataDirectory = getTestcaseDataDirectory(source);
        const filesBefore = fs.readdirSync(dataDirectory).sort();
        const original = getProblem(source)!;
        const edited = getProblem(source)!;
        edited.tests[0].input = 'edited input';
        edited.tests[0].output = 'edited output';
        const rename = fs.renameSync;
        const failedCommit = jest
            .spyOn(fs, 'renameSync')
            .mockImplementation((from, to) => {
                if (String(to) === metadataPath)
                    throw new Error('metadata commit failed');
                return rename(from, to);
            });
        try {
            expect(() =>
                saveProblem(
                    source,
                    edited,
                    new Map([
                        [
                            7,
                            {
                                input: Buffer.from('edited input'),
                                output: Buffer.from('edited output'),
                            },
                        ],
                    ]),
                ),
            ).toThrow('metadata commit failed');
        } finally {
            failedCommit.mockRestore();
        }
        expect(readFileSync(metadataPath)).toEqual(before);
        expect(fs.readdirSync(dataDirectory).sort()).toEqual(filesBefore);
        expect(readFileSync(path.join(dataDirectory, '7.in'))).toEqual(
            rawInput,
        );
        expect(readFileSync(path.join(dataDirectory, '7.out'))).toEqual(
            rawOutput,
        );
        expect(getProblem(source)).toEqual(original);
    });

    test('cache directory links cannot read or overwrite their target', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        const metadataPath = getProbSaveLocation(source);
        const before = readFileSync(metadataPath);
        const dataDirectory = getTestcaseDataDirectory(source);
        expect(path.dirname(dataDirectory)).toBe(directory);
        fs.rmSync(dataDirectory, { recursive: true });
        const targetDirectory = path.join(directory, 'outside-owned-cache');
        fs.mkdirSync(targetDirectory);
        const targetInput = path.join(targetDirectory, '7.in');
        const targetOutput = path.join(targetDirectory, '7.out');
        writeFileSync(targetInput, 'private target input');
        writeFileSync(targetOutput, 'private target output');
        fs.symlinkSync(
            targetDirectory,
            dataDirectory,
            process.platform === 'win32' ? 'junction' : 'dir',
        );
        expect(getProblem(source)).toBeNull();
        expect(() => saveProblem(source, problem)).toThrow('链接');
        expect(readFileSync(metadataPath)).toEqual(before);
        expect(readFileSync(targetInput, 'utf8')).toBe('private target input');
        expect(readFileSync(targetOutput, 'utf8')).toBe(
            'private target output',
        );
    });

    test('cache file links are rejected before reading or writing data', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        const cacheInput = path.join(getTestcaseDataDirectory(source), '7.in');
        const before = readFileSync(cacheInput);
        const lstat = fs.lstatSync;
        const linkedFile = jest.spyOn(fs, 'lstatSync').mockImplementation(((
            file: fs.PathLike,
        ) => {
            const stat = lstat(file);
            if (String(file) === cacheInput) stat.isSymbolicLink = () => true;
            return stat;
        }) as typeof fs.lstatSync);
        const read = jest.spyOn(fs, 'readFileSync');
        const write = jest.spyOn(fs, 'writeFileSync');
        try {
            expect(getProblem(source)).toBeNull();
            expect(() => saveProblem(source, problem)).toThrow('链接');
            expect(
                read.mock.calls.some(([file]) => String(file) === cacheInput),
            ).toBe(false);
            expect(write).not.toHaveBeenCalled();
        } finally {
            linkedFile.mockRestore();
            read.mockRestore();
            write.mockRestore();
        }
        expect(readFileSync(cacheInput)).toEqual(before);
    });

    test.each(['inline', 'file'] as const)(
        'sample group bodies are retained only for inline storage (%s)',
        (storage) => {
            const problem = fixture(source);
            problem.tests[0] = {
                id: 7,
                input: '2\n5\n8',
                output: '5\n8',
                storage,
                sampleGroups: {
                    input: { text: '2\n5\n8', groups: [0, 1, 2] },
                    output: { text: '5\n8', groups: [1, 2] },
                },
            };
            saveProblem(source, problem);
            if (storage === 'file') {
                expect(
                    getProblem(source)?.tests[0].sampleGroups,
                ).toBeUndefined();
                const stored = JSON.parse(
                    readFileSync(getProbSaveLocation(source), 'utf8'),
                ).tests[0];
                expect(stored.sampleGroups).toBeUndefined();
                expect(stored.input).toBeUndefined();
                expect(stored.output).toBeUndefined();
                writeFileSync(
                    path.join(getTestcaseDataDirectory(source), '7.in'),
                    '2\n9\n8',
                );
                expect(
                    readTestcaseField(
                        source,
                        getProblem(source)!.tests[0],
                        'input',
                    ),
                ).toEqual(Buffer.from('2\n9\n8'));
            } else {
                expect(getProblem(source)?.tests[0]).toEqual(problem.tests[0]);
                const location = getProbSaveLocation(source);
                const stored = JSON.parse(readFileSync(location, 'utf8'));
                stored.tests[0].input = '2\n9\n8';
                writeFileSync(location, JSON.stringify(stored));
            }
            expect(getProblem(source)?.tests[0].sampleGroups).toEqual(
                storage === 'file'
                    ? undefined
                    : {
                          output: problem.tests[0].sampleGroups!.output,
                      },
            );
        },
    );

    test('legacy file metadata becomes paths and ordinary saves keep raw data without text', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        const metadataPath = getProbSaveLocation(source);
        const stored = JSON.parse(readFileSync(metadataPath, 'utf8'));
        stored.tests[0].input = 'legacy copied body';
        stored.tests[0].sampleGroups = {
            input: { text: 'legacy copied body', groups: [0] },
        };
        writeFileSync(metadataPath, JSON.stringify(stored));
        const reloaded = getProblem(source)!;
        expect(reloaded.tests[0]).toMatchObject({
            input: '',
            output: '',
            storage: 'file',
        });
        expect(reloaded.tests[0].sampleGroups).toBeUndefined();
        saveProblem(source, reloaded);
        expect(readTestcaseField(source, reloaded.tests[0], 'input')).toEqual(
            Buffer.from('1\n'),
        );
        expect(
            readTestcaseField(
                source,
                { id: 7, input: '', output: '', storage: 'file' },
                'output',
            ),
        ).toEqual(Buffer.from('2\n'));
        const saved = JSON.parse(readFileSync(metadataPath, 'utf8')).tests[0];
        expect(saved.input).toBeUndefined();
        expect(saved.output).toBeUndefined();
        expect(saved.sampleGroups).toBeUndefined();
    });

    test('file fields cannot reference another problem cache', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        const before = readFileSync(getProbSaveLocation(source));
        const otherSource = path.join(directory, 'other.cpp');
        const other = fixture(otherSource);
        other.tests[0].storage = 'file';
        saveProblem(otherSource, other);
        const forged = getProblem(source)!;
        forged.tests[0].inputFile = getProblem(otherSource)!.tests[0].inputFile;
        expect(() => saveProblem(source, forged)).toThrow('不属于当前题目');
        expect(() =>
            readTestcaseField(source, forged.tests[0], 'input'),
        ).toThrow('不属于当前题目');
        expect(() =>
            resolveTestcaseFieldPath(source, forged.tests[0], 'input'),
        ).toThrow('不属于当前题目');
        expect(readFileSync(getProbSaveLocation(source))).toEqual(before);
    });

    test('missing file data fails instead of becoming an empty runtime input', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        const reloaded = getProblem(source)!;
        rmSync(reloaded.tests[0].inputFile!);
        expect(getProblem(source)).toBeNull();
        expect(() =>
            readTestcaseField(source, reloaded.tests[0], 'input'),
        ).toThrow('不存在');
        expect(() =>
            resolveTestcaseFieldPath(source, reloaded.tests[0], 'input'),
        ).toThrow('不存在');
        expect(() =>
            readTestcaseField(
                source,
                { id: 7, input: '', output: '', storage: 'file' },
                'input',
            ),
        ).toThrow('无法读取');
    });

    test('a legacy path-only save preserves the inline side of mixed file metadata', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        const metadataPath = getProbSaveLocation(source);
        const stored = JSON.parse(readFileSync(metadataPath, 'utf8'));
        delete stored.tests[0].outputFile;
        stored.tests[0].output = 'legacy inline output\r\n';
        writeFileSync(metadataPath, JSON.stringify(stored));
        const legacyTest = {
            id: 7,
            input: '',
            output: '',
            storage: 'file' as const,
        };
        expect(resolveTestcaseFieldPath(source, legacyTest, 'input')).toBe(
            path.join(getTestcaseDataDirectory(source), '7.in'),
        );
        expect(resolveTestcaseFieldPath(source, legacyTest, 'output')).toBe(
            getProblem(source)!.tests[0].outputFile,
        );
        expect(readTestcaseField(source, legacyTest, 'output')).toEqual(
            Buffer.from('legacy inline output\r\n'),
        );
        saveProblem(source, { ...problem, tests: [legacyTest] });
        const reloaded = getProblem(source)!;
        expect(reloaded.tests[0]).toMatchObject({
            input: '',
            output: '',
            storage: 'file',
        });
        expect(readTestcaseField(source, reloaded.tests[0], 'input')).toEqual(
            Buffer.from('1\n'),
        );
        expect(readTestcaseField(source, reloaded.tests[0], 'output')).toEqual(
            Buffer.from('legacy inline output\r\n'),
        );
    });

    test('a legacy path-only case can explicitly become inline without resurrecting old cache data', () => {
        const problem = fixture(source);
        problem.tests[0].storage = 'file';
        saveProblem(source, problem);
        const inline = {
            id: 7,
            input: '',
            output: '',
            storage: 'inline' as const,
        };
        saveProblem(source, { ...problem, tests: [inline] });
        expect(getProblem(source)?.tests).toEqual([inline]);
        expect(
            resolveTestcaseFieldPath(source, inline, 'input'),
        ).toBeUndefined();
        expect(existsSync(getTestcaseDataDirectory(source))).toBe(false);
    });
});
