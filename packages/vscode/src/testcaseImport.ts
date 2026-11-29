import fs from 'fs';
import path from 'path';
import AdmZip from 'adm-zip';
import yauzl from 'yauzl';
import crypto from 'crypto';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { ownedTestcaseFile, retainPendingTestcaseFile, testcaseDirectoryExists } from './parser';
import {
    classifyTestcaseFile,
    resolveTestcaseFilePair,
} from './testcaseFilePair';

const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_ENTRIES = 10_000;

type Entry = {
    name: string;
    read: () => Buffer;
    size: number;
};
type CacheEntry = {
    name: string;
    size: number;
    open: () => Readable | Promise<Readable>;
    uncompressedSize?: number;
    crc32?: number;
};
type Pair<T = Entry> = { input?: T; output?: T; sourceName: string };

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++)
        value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value >>> 0;
});

const updateCrc32 = (crc: number, data: Buffer): number => {
    for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
    return crc;
};

export type ImportedTestcaseData = {
    input: Buffer;
    output: Buffer;
    sourceName: string;
};

export type ImportedTestcase = {
    input: string;
    output: string;
    sourceName: string;
};

const naturalCompare = (left: string, right: string): number =>
    left.localeCompare(right, undefined, {
        numeric: true,
        sensitivity: 'base',
    });

const checkEntrySizes = (entries: readonly { name: string; size: number }[]): void => {
    let totalBytes = 0;
    for (const entry of entries) {
        if (!Number.isSafeInteger(entry.size) || entry.size < 0)
            throw new Error(`测试点文件大小无效：${entry.name}`);
        if (entry.size > MAX_FILE_BYTES)
            throw new Error(`测试点文件过大：${entry.name}`);
        totalBytes += entry.size;
        if (totalBytes > MAX_TOTAL_BYTES)
            throw new Error('测试点压缩包或目录过大。');
    }
};

const readPairs = (pairs: readonly Pair[]): ImportedTestcaseData[] => {
    const entries: Entry[] = [];
    for (const pair of pairs) {
        entries.push(pair.input!);
        if (pair.output) entries.push(pair.output);
    }
    checkEntrySizes(entries);
    let readBytes = 0;
    const read = (entry: Entry): Buffer => {
        const data = entry.read();
        if (data.length > MAX_FILE_BYTES)
            throw new Error(`测试点文件过大：${entry.name}`);
        readBytes += data.length;
        if (readBytes > MAX_TOTAL_BYTES)
            throw new Error('测试点压缩包或目录过大。');
        return data;
    };
    return pairs.map((pair) => ({
        input: read(pair.input!),
        output: pair.output ? read(pair.output) : Buffer.alloc(0),
        sourceName: pair.sourceName,
    }));
};

const pairEntries = <T extends { name: string; size: number }>(entries: T[]): Pair<T>[] => {
    const classifiedEntries = entries.map((entry) => ({
        entry,
        classified: classifyTestcaseFile(entry.name),
    }));
    const recognized = classifiedEntries.filter((item) => item.classified);
    if (entries.length === 2 && recognized.length === 1) {
        const { inputIndex, outputIndex } = resolveTestcaseFilePair(
            entries.map((entry) => entry.name),
        );
        return [
            {
                input: entries[inputIndex],
                output: entries[outputIndex],
                sourceName: recognized[0].classified!.key,
            },
        ];
    }
    const pairs = new Map<string, Pair<T>>();
    checkEntrySizes(recognized.map((item) => item.entry));
    for (const { entry, classified } of classifiedEntries) {
        if (!classified) continue;
        const key = classified.key.toLowerCase();
        const pair = pairs.get(key) ?? { sourceName: classified.key };
        if (pair[classified.role])
            throw new Error(
                `测试点${classified.role === 'input' ? '输入' : '输出'}重复：${
                    entry.name
                }`,
            );
        pair[classified.role] = entry;
        if (classified.role === 'input') pair.sourceName = classified.key;
        pairs.set(key, pair);
    }
    const complete = [...pairs.entries()]
        .filter(([, pair]) => pair.input)
        .sort(([left], [right]) => naturalCompare(left, right));
    if (complete.length === 0)
        throw new Error(
            '未找到测试点输入，请使用 .in、.input、.i 或 input1.txt 文件。',
        );
    return complete.map(([, pair]) => pair);
};

const directoryEntries = (root: string): Entry[] => {
    const entries: Entry[] = [];
    const visit = (directory: string) => {
        for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, item.name);
            if (item.isDirectory()) visit(file);
            else if (item.isFile()) {
                const relative = path.relative(root, file).replace(/\\/g, '/');
                const size = fs.statSync(file).size;
                entries.push({
                    name: relative,
                    size,
                    read: () => fs.readFileSync(file),
                });
            }
        }
    };
    visit(root);
    return entries;
};

const readTestcaseDataFromPath = (
    selectedPath: string,
): ImportedTestcaseData[] => {
    const stat = fs.statSync(selectedPath);
    if (stat.isDirectory()) return readPairs(pairEntries(directoryEntries(selectedPath)));
    if (!stat.isFile() || path.extname(selectedPath).toLowerCase() !== '.zip')
        throw new Error('请选择测试点目录或 ZIP 压缩包。');
    if (stat.size > MAX_TOTAL_BYTES)
        throw new Error('测试点压缩包或目录过大。');
    const zip = new AdmZip(selectedPath);
    return readPairs(pairEntries(
        zip
            .getEntries()
            .filter((entry) => !entry.isDirectory)
            .map((entry) => ({
                name: entry.entryName,
                size: Math.max(entry.header.size, entry.header.compressedSize),
                read: () => entry.getData(),
            })),
    ));
};

export const resolveTestcaseDataFiles = (
    paths: readonly string[],
): { inputPath: string; outputPath: string } => {
    if (paths.length !== 2) throw new Error('请选择两个测试数据文件。');
    const entries = paths.map((file) => {
        const stat = fs.statSync(file);
        if (!stat.isFile() || path.extname(file).toLowerCase() === '.zip')
            throw new Error('请选择两个测试数据文件。');
        return {
            name: path.basename(file),
            size: stat.size,
            read: () => fs.readFileSync(file),
        };
    });
    checkEntrySizes(entries);
    const { inputIndex, outputIndex } = resolveTestcaseFilePair(
        entries.map((entry) => entry.name),
    );
    return { inputPath: paths[inputIndex], outputPath: paths[outputIndex] };
};

export const readTestcaseDataFromPaths = (
    paths: readonly string[],
): ImportedTestcaseData[] => {
    if (paths.length === 1) return readTestcaseDataFromPath(paths[0]);
    const { inputPath, outputPath } = resolveTestcaseDataFiles(paths);
    const entry = (file: string): Entry => ({
        name: path.basename(file),
        size: fs.statSync(file).size,
        read: () => fs.readFileSync(file),
    });
    const sourceName = (classifyTestcaseFile(path.basename(inputPath)) ??
        classifyTestcaseFile(path.basename(outputPath)))!.key;
    return readPairs([
        { input: entry(inputPath), output: entry(outputPath), sourceName },
    ]);
};

export const readTestcasesFromPaths = (
    paths: readonly string[],
): ImportedTestcase[] =>
    readTestcaseDataFromPaths(paths).map((testcase) => ({
        input: testcase.input.toString('utf8'),
        output: testcase.output.toString('utf8'),
        sourceName: testcase.sourceName,
    }));

export const readTestcasesFromPath = (
    selectedPath: string,
): ImportedTestcase[] => readTestcasesFromPaths([selectedPath]);

export type CachedTestcaseData = {
    inputFile: string;
    outputFile: string;
    sourceName: string;
};

/** Import directly into owned cache files; no testcase body reaches UI state. */
export const cacheTestcaseDataFromPaths = async (
    paths: readonly string[],
    dataDirectory: string,
): Promise<{ tests: CachedTestcaseData[]; cleanup: () => Promise<void>; release: () => void }> => {
    const createdFiles: string[] = [];
    const pending: (() => void)[] = [];
    const release = () => { for (const stopRetaining of pending.splice(0)) stopRetaining(); };
    const cleanup = async () => {
        const failures: unknown[] = [];
        try {
            for (const file of createdFiles) {
                try {
                    ownedTestcaseFile(dataDirectory, path.basename(file));
                    await fs.promises.unlink(file);
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(error);
                }
            }
        } finally {
            release();
        }
        if (failures.length) throw failures[0];
    };
    let zip: yauzl.ZipFile | undefined;
    let zipError: Error | undefined;
    let zipSource: Readable | undefined;
    let zipClosed = false;
    const onZipError = (error: Error) => {
        zipError = error;
        zipSource?.destroy(error);
    };
    const closeZip = async () => {
        const closing = zip;
        zip = undefined;
        if (!closing) return;
        try {
            if (!zipClosed) await new Promise<void>((resolve, reject) => {
                const finish = () => {
                    closing.removeListener('error', fail);
                    resolve();
                };
                const fail = (error: Error) => {
                    closing.removeListener('close', finish);
                    reject(error);
                };
                closing.once('close', finish);
                closing.once('error', fail);
                try { if (closing.isOpen) closing.close(); }
                catch (error) { fail(error as Error); }
            });
            if (zipError) throw zipError;
        } finally {
            closing.removeListener('error', onZipError);
        }
    };
    const entryForFile = async (file: string, name = path.basename(file)): Promise<CacheEntry> => {
        const stat = await fs.promises.stat(file);
        if (!stat.isFile()) throw new Error('请选择测试点数据文件。');
        return { name, size: stat.size, open: () => fs.createReadStream(file) };
    };
    const collectDirectory = async (root: string): Promise<CacheEntry[]> => {
        const entries: CacheEntry[] = [];
        let count = 0;
        const visit = async (directory: string) => {
            for (const item of await fs.promises.readdir(directory, { withFileTypes: true })) {
                if (++count > MAX_ENTRIES) throw new Error('测试点目录条目过多（最多 10000 项）。');
                const file = path.join(directory, item.name);
                if (item.isDirectory()) await visit(file);
                else if (item.isFile())
                    entries.push(await entryForFile(file, path.relative(root, file).replace(/\\/g, '/')));
            }
        };
        await visit(root);
        return entries;
    };
    const collectZip = async (file: string): Promise<CacheEntry[]> => {
        try {
            zip = await yauzl.openPromise(file, {
                lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true,
            });
        } catch {
            throw new Error('无法读取测试点 ZIP 压缩包。');
        }
        zip.once('close', () => { zipClosed = true; });
        zip.on('error', onZipError);
        if (zip.entryCount > MAX_ENTRIES) throw new Error('测试点 ZIP 条目过多（最多 10000 项）。');
        const opened = zip;
        const entries: CacheEntry[] = [];
        let totalBytes = 0;
        let count = 0;
        try {
            for await (const item of opened.eachEntry()) {
                if (++count > MAX_ENTRIES) throw new Error('测试点 ZIP 条目过多（最多 10000 项）。');
                if (item.fileName.endsWith('/')) continue;
                if (!item.canDecodeFileData())
                    throw new Error('测试点 ZIP 使用了不支持的压缩或加密格式。');
                const entry: CacheEntry = {
                    name: item.fileName,
                    size: Math.max(item.compressedSize, item.uncompressedSize),
                    uncompressedSize: item.uncompressedSize,
                    crc32: item.crc32,
                    open: async () => {
                        if (zipError) throw zipError;
                        const source = await opened.openReadStreamPromise(item);
                        if (zipError) { source.destroy(); throw zipError; }
                        return source;
                    },
                };
                checkEntrySizes([entry]);
                totalBytes += entry.size;
                if (totalBytes > MAX_TOTAL_BYTES) throw new Error('测试点压缩包或目录过大。');
                entries.push(entry);
            }
        } catch (error) {
            if (error instanceof Error && error.message.startsWith('测试点')) throw error;
            throw new Error('测试点 ZIP 已损坏或格式不受支持。');
        }
        return entries;
    };
    let totalBytes = 0;
    const save = async (entry: CacheEntry | undefined, extension: 'in' | 'out') => {
        const name = `${crypto.randomBytes(8).readBigUInt64BE().toString()}.${extension}`;
        const file = ownedTestcaseFile(dataDirectory, name);
        // Create and retain in the same turn, before autosave can collect it.
        const descriptor = fs.openSync(file, 'wx', 0o600);
        createdFiles.push(file);
        let stream: fs.WriteStream | undefined;
        let source: Readable | undefined;
        try {
            pending.push(retainPendingTestcaseFile(dataDirectory, file));
            source = entry ? await entry.open() : Readable.from([]);
            if (entry?.crc32 !== undefined) zipSource = source;
            if (zipError) throw zipError;
            let bytes = 0;
            let crc = 0xffffffff;
            stream = fs.createWriteStream(file, { fd: descriptor });
            await pipeline(source, new Transform({
                transform(chunk: Buffer, _encoding, callback) {
                    bytes += chunk.length;
                    totalBytes += chunk.length;
                    if (bytes > MAX_FILE_BYTES || totalBytes > MAX_TOTAL_BYTES) {
                        callback(new Error('测试点数据文件过大。'));
                        return;
                    }
                    if (entry?.crc32 !== undefined) crc = updateCrc32(crc, chunk);
                    callback(null, chunk);
                },
                flush(callback) {
                    if (entry?.uncompressedSize !== undefined && bytes !== entry.uncompressedSize)
                        callback(new Error('测试点 ZIP 数据长度不符。'));
                    else if (entry?.crc32 !== undefined && ((crc ^ 0xffffffff) >>> 0) !== entry.crc32)
                        callback(new Error('测试点 ZIP 数据 CRC 校验失败。'));
                    else callback();
                },
            }), stream);
        } catch (error) {
            if (entry?.crc32 !== undefined && !(error instanceof Error && error.message.startsWith('测试点')))
                throw new Error('测试点 ZIP 数据已损坏或无法读取。');
            throw error;
        } finally {
            if (zipSource === source) zipSource = undefined;
            source?.destroy();
            if (stream) stream.destroy();
            else fs.closeSync(descriptor);
        }
        return file;
    };
    try {
        let pairs: Pair<CacheEntry>[];
        if (paths.length === 1) {
            const selectedPath = paths[0];
            const stat = await fs.promises.stat(selectedPath);
            if (stat.isDirectory()) pairs = pairEntries(await collectDirectory(selectedPath));
            else {
                if (!stat.isFile() || path.extname(selectedPath).toLowerCase() !== '.zip')
                    throw new Error('请选择测试点目录或 ZIP 压缩包。');
                if (stat.size > MAX_TOTAL_BYTES) throw new Error('测试点压缩包或目录过大。');
                pairs = pairEntries(await collectZip(selectedPath));
            }
        } else {
            if (paths.length !== 2) throw new Error('请选择两个测试点数据文件。');
            const entries = await Promise.all(paths.map((file) => entryForFile(file)));
            if (paths.some((file) => path.extname(file).toLowerCase() === '.zip'))
                throw new Error('请选择两个测试点数据文件。');
            const { inputIndex, outputIndex } = resolveTestcaseFilePair(entries.map((entry) => entry.name));
            pairs = [{ input: entries[inputIndex], output: entries[outputIndex],
                sourceName: (classifyTestcaseFile(entries[inputIndex].name) ?? classifyTestcaseFile(entries[outputIndex].name))!.key }];
        }
        checkEntrySizes(pairs.flatMap((pair) => pair.output ? [pair.input!, pair.output] : [pair.input!]));
        testcaseDirectoryExists(dataDirectory);
        await fs.promises.mkdir(dataDirectory, { recursive: true });
        testcaseDirectoryExists(dataDirectory);
        const tests: CachedTestcaseData[] = [];
        for (const pair of pairs) tests.push({
            sourceName: pair.sourceName,
            inputFile: await save(pair.input, 'in'),
            outputFile: await save(pair.output, 'out'),
        });
        await closeZip();
        return { tests, cleanup, release };
    } catch (error) {
        await cleanup().catch((cleanupError) => globalThis.logger?.warn?.('Could not clean imported testcase files', cleanupError));
        throw error;
    } finally {
        await closeZip().catch((error) => globalThis.logger?.warn?.('Could not close imported testcase ZIP', error));
    }
};
