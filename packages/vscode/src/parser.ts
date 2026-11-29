import path from 'path';
import fs from 'fs';
import { Problem, TestCase } from './types';
import { getSaveLocationPref } from './preferences';
import crypto from 'crypto';
import { sampleGroupsForText } from '@cph/protocol';
import { normalizeLocalTimeLimit } from './localTimeLimit';

export const TESTCASE_INLINE_LIMIT_BYTES = 64 * 1024;
const pendingTestcaseFiles = new Set<string>();

type StoredTestCase = {
    id: number;
    input?: string;
    output?: string;
    inputFile?: string;
    outputFile?: string;
    storage?: 'inline' | 'file';
    sampleGroups?: TestCase['sampleGroups'];
};

type StoredProblem = Omit<Problem, 'tests'> & { tests: StoredTestCase[] };

/**
 *  Get the location (file path) to save the generated problem file in. If save
 *  location is available in preferences, returns that, otherwise returns the
 *  director of active file. The extension is `.prob`.
 *
 *  @param srcPath location of the source code
 */
export const getProbSaveLocation = (srcPath: string): string => {
    const savePreference = getSaveLocationPref();
    const srcFileName = path.basename(srcPath);
    const srcFolder = path.dirname(srcPath);
    const hash = crypto
        .createHash('md5')
        .update(srcPath)
        .digest('hex')
        .substr(0);
    const baseProbName = `.${srcFileName}_${hash}.prob`;
    const cphFolder = path.join(srcFolder, '.cph');
    if (savePreference && savePreference !== '') {
        return path.join(savePreference, baseProbName);
    }
    return path.join(cphFolder, baseProbName);
};

/** Directory owned by one problem for external testcase input/output data. */
export const getTestcaseDataDirectory = (srcPath: string): string => {
    const hash = crypto
        .createHash('md5')
        .update(srcPath)
        .digest('hex')
        .slice(0, 16);
    return path.resolve(
        path.dirname(getProbSaveLocation(srcPath)),
        `${hash}.prob.data`,
    );
};

const testcaseStoragePaths = (srcPath: string) => {
    const probPath = path.resolve(getProbSaveLocation(srcPath));
    const dataDirectory = path.resolve(getTestcaseDataDirectory(srcPath));
    const legacyDirectory = `${probPath}.data`;
    if (
        path.dirname(dataDirectory) !== path.dirname(probPath) ||
        path.dirname(legacyDirectory) !== path.dirname(probPath) ||
        !/^[a-f\d]{16}\.prob\.data$/.test(path.basename(dataDirectory)) ||
        dataDirectory === legacyDirectory
    )
        throw new Error('测试点目录不是由 exCPH 创建的。');
    return { probPath, dataDirectory, legacyDirectory };
};

const existingStat = (file: string): fs.Stats | undefined => {
    try {
        return fs.lstatSync(file);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw err;
    }
};

export const testcaseDirectoryExists = (dataDirectory: string): boolean => {
    const stat = existingStat(dataDirectory);
    if (!stat) return false;
    if (stat.isSymbolicLink()) throw new Error('测试点保存目录不能是链接。');
    if (!stat.isDirectory()) throw new Error('测试点保存目录无效。');
    return true;
};

export const ownedTestcaseFile = (
    dataDirectory: string,
    fileName: string,
): string => {
    if (
        path.basename(fileName) !== fileName ||
        !/^\d+\.(?:in|out)$/.test(fileName)
    )
        throw new Error(`测试点数据文件无效：${fileName}`);
    const resolved = path.resolve(dataDirectory, fileName);
    if (path.dirname(resolved) !== path.resolve(dataDirectory))
        throw new Error(`测试点数据文件超出保存目录：${fileName}`);
    testcaseDirectoryExists(dataDirectory);
    const stat = existingStat(resolved);
    if (stat?.isSymbolicLink())
        throw new Error(`测试点数据文件不能是链接：${fileName}`);
    if (stat && !stat.isFile())
        throw new Error(`测试点数据文件无效：${fileName}`);
    return resolved;
};

const requiredTestcaseFile = (
    dataDirectory: string,
    fileName: string,
): string => {
    const file = ownedTestcaseFile(dataDirectory, fileName);
    if (!existingStat(file))
        throw new Error(`测试点数据文件不存在：${fileName}`);
    return file;
};

const testcaseFileName = (dataDirectory: string, file: string): string => {
    const fileName = path.basename(file);
    if (
        !path.isAbsolute(file) ||
        path.resolve(file) !== ownedTestcaseFile(dataDirectory, fileName)
    )
        throw new Error('测试点数据文件不属于当前题目。');
    requiredTestcaseFile(dataDirectory, fileName);
    return fileName;
};

/** Rename only the exact legacy sibling; metadata uses unchanged relative names. */
const migrateLegacyTestcaseDirectory = (
    srcPath: string,
    tests?: readonly StoredTestCase[],
): string => {
    const { probPath, dataDirectory, legacyDirectory } =
        testcaseStoragePaths(srcPath);
    const legacyExists = testcaseDirectoryExists(legacyDirectory);
    const currentExists = testcaseDirectoryExists(dataDirectory);
    if (!legacyExists) return dataDirectory;
    if (currentExists)
        throw new Error('新旧测试点目录同时存在，无法覆盖或合并。');
    if (
        [...pendingTestcaseFiles].some((file) =>
            file.startsWith(`${legacyDirectory}${path.sep}`),
        )
    )
        throw new Error('请等待旧测试点导入结束后再迁移。');
    const validateTree = (directory: string) => {
        testcaseDirectoryExists(directory);
        for (const entry of fs.readdirSync(directory, {
            withFileTypes: true,
        })) {
            if (entry.isSymbolicLink())
                throw new Error('测试点保存目录不能包含链接。');
            if (entry.isDirectory())
                validateTree(path.join(directory, entry.name));
            else if (!entry.isFile())
                throw new Error('测试点保存目录包含无效文件。');
        }
    };
    validateTree(legacyDirectory);
    if (!tests) {
        try {
            const stored = JSON.parse(
                fs.readFileSync(probPath, 'utf8'),
            ) as StoredProblem;
            if (!Array.isArray(stored.tests))
                throw new Error('旧题目测试点信息无效，无法迁移。');
            tests = stored.tests;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            tests = [];
        }
    }
    for (const test of tests) {
        if (test.inputFile !== undefined)
            requiredTestcaseFile(legacyDirectory, test.inputFile);
        if (test.outputFile !== undefined)
            requiredTestcaseFile(legacyDirectory, test.outputFile);
    }
    if (existingStat(dataDirectory))
        throw new Error('新的测试点目录已存在，无法覆盖。');
    fs.renameSync(legacyDirectory, dataDirectory);
    return dataDirectory;
};

const sourceTestcaseFileName = (
    srcPath: string,
    dataDirectory: string,
    file: string,
): string => {
    const { legacyDirectory } = testcaseStoragePaths(srcPath);
    // Persisted webview snapshots may still carry the former absolute paths.
    // Remap only that exact source's former cache, then validate the new file.
    const canonical =
        path.isAbsolute(file) &&
        path.dirname(path.resolve(file)) === legacyDirectory
            ? path.join(dataDirectory, path.basename(file))
            : file;
    return testcaseFileName(dataDirectory, canonical);
};

const shouldStoreTestAsFile = (test: StoredTestCase): boolean =>
    test.storage === 'file' ||
    test.inputFile !== undefined ||
    test.outputFile !== undefined ||
    Buffer.byteLength(test.input ?? '', 'utf8') > TESTCASE_INLINE_LIMIT_BYTES ||
    Buffer.byteLength(test.output ?? '', 'utf8') > TESTCASE_INLINE_LIMIT_BYTES;

const hydrateTest = (dataDirectory: string, test: StoredTestCase): TestCase => {
    const fileBacked = shouldStoreTestAsFile(test);
    const hydrated: TestCase = {
        id: test.id,
        input: fileBacked ? '' : test.input ?? '',
        output: fileBacked ? '' : test.output ?? '',
        storage: fileBacked ? 'file' : 'inline',
    };
    if (test.inputFile !== undefined)
        hydrated.inputFile = requiredTestcaseFile(
            dataDirectory,
            test.inputFile,
        );
    if (test.outputFile !== undefined)
        hydrated.outputFile = requiredTestcaseFile(
            dataDirectory,
            test.outputFile,
        );
    if (fileBacked) return hydrated;
    const sampleGroups = sampleGroupsForText(
        test.sampleGroups,
        hydrated.input,
        hydrated.output,
    );
    if (sampleGroups) hydrated.sampleGroups = sampleGroups;
    return hydrated;
};

/** Get the problem for a source, `null` if does not exist on the filesystem. */
export const getProblem = (srcPath: string): Problem | null => {
    const probPath = getProbSaveLocation(srcPath);
    try {
        const stored = JSON.parse(
            fs.readFileSync(probPath, 'utf8'),
        ) as StoredProblem;
        if (!Array.isArray(stored.tests)) return null;
        const dataDirectory = migrateLegacyTestcaseDirectory(
            srcPath,
            stored.tests,
        );
        // Validate every existing cache reference before migrating any legacy
        // text. Missing data must not be replaced with an empty cache file.
        const problem: Problem = {
            ...stored,
            srcPath,
            localTimeLimitMs: normalizeLocalTimeLimit(stored.localTimeLimitMs),
            tests: stored.tests.map((test) => hydrateTest(dataDirectory, test)),
        };
        if (
            stored.tests.some(
                (test) =>
                    shouldStoreTestAsFile(test) &&
                    (test.inputFile === undefined ||
                        test.outputFile === undefined),
            )
        ) {
            const migration: Problem = {
                ...problem,
                tests: problem.tests.map((test, index) => {
                    const previous = stored.tests[index];
                    if (!shouldStoreTestAsFile(previous)) return test;
                    // These strings are used only to create missing cache
                    // files. Existing paths retain their original raw bytes.
                    return {
                        ...test,
                        input:
                            previous.inputFile === undefined
                                ? previous.input ?? ''
                                : '',
                        output:
                            previous.outputFile === undefined
                                ? previous.output ?? ''
                                : '',
                    };
                }),
            };
            saveProblem(srcPath, migration);
            return getProblem(srcPath);
        }
        return problem;
    } catch (err) {
        globalThis.logger?.warn?.('Could not load problem data', probPath, err);
        return null;
    }
};

/** Compare only metadata; never load testcase data to validate a view write. */
export const hasCurrentProblemRevision = (problem: Problem): boolean => {
    try {
        const stored = JSON.parse(
            fs.readFileSync(getProbSaveLocation(problem.srcPath), 'utf8'),
        ) as StoredProblem;
        return Array.isArray(stored.tests) &&
            stored.importRevision === problem.importRevision;
    } catch {
        return false;
    }
};

const resolveTestcaseFieldSource = (
    srcPath: string,
    test: TestCase,
    field: 'input' | 'output',
): { file?: string; text: string } => {
    const fileField = field === 'input' ? 'inputFile' : 'outputFile';
    let file = test[fileField];
    if (file === undefined && test.storage === 'file') {
        const storedProblem = getProblem(srcPath);
        if (!storedProblem) throw new Error('测试点数据无法读取。');
        const storedTest = storedProblem.tests.find(
            (item) => item.id === test.id,
        );
        if (!storedTest) throw new Error('测试点数据不存在。');
        file = storedTest[fileField];
        if (file === undefined) return { text: storedTest[field] };
    }
    if (file === undefined) return { text: test[field] };
    const dataDirectory = migrateLegacyTestcaseDirectory(srcPath);
    const fileName = sourceTestcaseFileName(srcPath, dataDirectory, file);
    return { file: requiredTestcaseFile(dataDirectory, fileName), text: '' };
};

/** Resolve an owned cache path for streaming without loading its contents. */
export const resolveTestcaseFieldPath = (
    srcPath: string,
    test: TestCase,
    field: 'input' | 'output',
): string | undefined => resolveTestcaseFieldSource(srcPath, test, field).file;

/** Read original bytes only when a testcase field is needed by the runner. */
export const readTestcaseField = (
    srcPath: string,
    test: TestCase,
    field: 'input' | 'output',
): Buffer => {
    const source = resolveTestcaseFieldSource(srcPath, test, field);
    return source.file
        ? fs.readFileSync(source.file)
        : Buffer.from(source.text, 'utf8');
};

/** Protect an owned cache copy until the import commits or removes it. */
export const retainPendingTestcaseFile = (
    dataDirectory: string,
    file: string,
): (() => void) => {
    const fileName = testcaseFileName(dataDirectory, file);
    const ownedFile = requiredTestcaseFile(dataDirectory, fileName);
    pendingTestcaseFiles.add(ownedFile);
    let retained = true;
    return () => {
        if (!retained) return;
        retained = false;
        pendingTestcaseFiles.delete(ownedFile);
    };
};

const removeUnusedTestcaseFiles = (
    dataDirectory: string,
    expected: ReadonlySet<string>,
) => {
    if (!testcaseDirectoryExists(dataDirectory)) return;
    for (const entry of fs.readdirSync(dataDirectory, {
        withFileTypes: true,
    })) {
        if (
            entry.isFile() &&
            /^\d+\.(?:in|out)$/.test(entry.name) &&
            !expected.has(entry.name)
        ) {
            const file = ownedTestcaseFile(dataDirectory, entry.name);
            if (!pendingTestcaseFiles.has(file))
                fs.rmSync(file, { force: true });
        }
    }
    if (fs.readdirSync(dataDirectory).length === 0) fs.rmdirSync(dataDirectory);
};

export type ImportedTestcaseData = { input: Buffer; output: Buffer };

/** Save problem metadata and owned testcase data. */
export const saveProblem = (
    srcPath: string,
    problem: Problem,
    importedData?: ReadonlyMap<number, ImportedTestcaseData>,
) => {
    const probPath = getProbSaveLocation(srcPath);
    const probFolder = path.dirname(probPath);
    const dataDirectory = getTestcaseDataDirectory(srcPath);
    const createdFiles: string[] = [];
    const temporaryProbPath = `${probPath}.${crypto
        .randomBytes(8)
        .toString('hex')}.tmp`;
    let metadataSaved = false;
    try {
        for (const [id, data] of importedData ?? []) {
            const test = problem.tests.find((item) => item.id === id);
            const pathOnly =
                test?.storage === 'file' &&
                test.input === '' &&
                test.output === '';
            if (
                !test ||
                !Buffer.isBuffer(data.input) ||
                !Buffer.isBuffer(data.output) ||
                (!pathOnly &&
                    (data.input.toString('utf8') !== test.input ||
                        data.output.toString('utf8') !== test.output))
            )
                throw new Error('导入的数据与测试点内容不一致。');
        }
        migrateLegacyTestcaseDirectory(srcPath);
        for (const test of problem.tests) {
            if (test.inputFile !== undefined)
                sourceTestcaseFileName(srcPath, dataDirectory, test.inputFile);
            if (test.outputFile !== undefined)
                sourceTestcaseFileName(srcPath, dataDirectory, test.outputFile);
        }
        if (testcaseDirectoryExists(dataDirectory)) {
            for (const entry of fs.readdirSync(dataDirectory, {
                withFileTypes: true,
            })) {
                if (entry.isSymbolicLink())
                    throw new Error('测试点保存目录不能包含链接。');
            }
        }
        if (!fs.existsSync(probFolder)) {
            fs.mkdirSync(probFolder, { recursive: true });
        }
        const previousTests = new Map<number, StoredTestCase>();
        try {
            const previous = JSON.parse(
                fs.readFileSync(probPath, 'utf8'),
            ) as StoredProblem;
            if (Array.isArray(previous.tests)) {
                for (const test of previous.tests)
                    previousTests.set(test.id, test);
            }
        } catch (err) {
            if (
                (err as NodeJS.ErrnoException).code !== 'ENOENT' &&
                !(err instanceof SyntaxError)
            )
                throw err;
        }
        const expectedFiles = new Set<string>();
        const writeData = (
            fileName: string,
            text: string,
            data?: Buffer,
        ): string => {
            let file = ownedTestcaseFile(dataDirectory, fileName);
            if (fs.existsSync(file)) {
                const current = fs.readFileSync(file);
                if (
                    data
                        ? current.equals(data)
                        : current.toString('utf8') === text
                )
                    return fileName;
                // Metadata must continue to reference the original bytes until
                // commit. Write changed data to a fresh owned numeric filename.
                const extension = path.extname(fileName);
                do {
                    const version = crypto
                        .randomBytes(8)
                        .readBigUInt64BE()
                        .toString();
                    fileName = `${version}${extension}`;
                    file = ownedTestcaseFile(dataDirectory, fileName);
                } while (existingStat(file));
            }
            createdFiles.push(file);
            try {
                fs.writeFileSync(file, data ?? text, {
                    encoding: data ? undefined : 'utf8',
                    flag: 'wx',
                });
            } catch (err) {
                // An exclusive-create collision belongs to another writer.
                if ((err as NodeJS.ErrnoException).code === 'EEXIST')
                    createdFiles.pop();
                throw err;
            }
            return fileName;
        };
        const tests: StoredTestCase[] = problem.tests.map((test) => {
            const external =
                shouldStoreTestAsFile(test) || importedData?.has(test.id);
            if (!external) {
                const sampleGroups = sampleGroupsForText(
                    test.sampleGroups,
                    test.input,
                    test.output,
                );
                return {
                    id: test.id,
                    input: test.input,
                    output: test.output,
                    storage: 'inline',
                    sampleGroups,
                };
            }
            fs.mkdirSync(dataDirectory, { recursive: true });
            testcaseDirectoryExists(dataDirectory);
            const previous = previousTests.get(test.id);
            const imported = importedData?.get(test.id);
            const legacyPathOnly =
                test.storage === 'file' &&
                test.inputFile === undefined &&
                test.outputFile === undefined &&
                test.input === '' &&
                test.output === '' &&
                (previous?.inputFile !== undefined ||
                    previous?.outputFile !== undefined);
            const saveField = (field: 'input' | 'output'): string => {
                const fileField =
                    field === 'input' ? 'inputFile' : 'outputFile';
                const cachedFile = test[fileField];
                if (cachedFile !== undefined && !imported)
                    return sourceTestcaseFileName(
                        srcPath,
                        dataDirectory,
                        cachedFile,
                    );
                if (legacyPathOnly && !imported && previous?.[fileField]) {
                    requiredTestcaseFile(dataDirectory, previous[fileField]!);
                    return previous[fileField]!;
                }
                return writeData(
                    previous?.[fileField] ??
                        `${test.id}.${field === 'input' ? 'in' : 'out'}`,
                    legacyPathOnly && !imported
                        ? previous?.[field] ?? ''
                        : test[field],
                    imported?.[field],
                );
            };
            const inputFile = saveField('input');
            const outputFile = saveField('output');
            expectedFiles.add(inputFile);
            expectedFiles.add(outputFile);
            return {
                id: test.id,
                inputFile,
                outputFile,
                storage: 'file',
            };
        });
        const stored: StoredProblem = {
            ...problem,
            srcPath,
            localTimeLimitMs: normalizeLocalTimeLimit(problem.localTimeLimitMs),
            tests,
        };
        fs.writeFileSync(temporaryProbPath, JSON.stringify(stored), {
            encoding: 'utf8',
            flag: 'wx',
        });
        fs.renameSync(temporaryProbPath, probPath);
        metadataSaved = true;
        try {
            removeUnusedTestcaseFiles(dataDirectory, expectedFiles);
        } catch (err) {
            globalThis.logger?.warn?.(
                'Could not remove unused testcase data',
                err,
            );
        }
    } catch (err) {
        if (!metadataSaved) {
            for (const file of createdFiles) {
                try {
                    fs.rmSync(file, { force: true });
                } catch {
                    /* Keep the original save error. */
                }
            }
        }
        try {
            fs.rmSync(temporaryProbPath, { force: true });
        } catch {
            /* Keep the original save error. */
        }
        throw new Error(String(err));
    }
};

/** Removes only storage paths derived from the exact source file. */
export const deleteStoredProblem = (srcPath: string): void => {
    const { probPath } = testcaseStoragePaths(srcPath);
    const dataDirectory = migrateLegacyTestcaseDirectory(srcPath);
    fs.rmSync(probPath, { force: true });
    fs.rmSync(dataDirectory, { recursive: true, force: true });
};
