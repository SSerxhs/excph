import path from 'path';
import fs from 'fs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import AdmZip from 'adm-zip';
import yauzl from 'yauzl';
import * as parser from '../parser';
import {
    readTestcaseDataFromPaths,
    readTestcasesFromPath,
    readTestcasesFromPaths,
    resolveTestcaseDataFiles,
    cacheTestcaseDataFromPaths,
} from '../testcaseImport';

jest.mock('../preferences', () => ({ getSaveLocationPref: jest.fn() }));

describe('Testcase directory and ZIP import', () => {
    let directory: string;
    beforeEach(() => {
        directory = mkdtempSync(path.join(tmpdir(), 'excph-import-'));
    });
    afterEach(() => {
        jest.restoreAllMocks();
        rmSync(directory, { recursive: true, force: true });
    });

    const file = (name: string, data: string | Buffer): string => {
        const target = path.join(directory, name);
        writeFileSync(target, data);
        return target;
    };

    const archive = (entries: [string, string | Buffer][]): string => {
        const zip = new AdmZip();
        for (const [name, data] of entries)
            zip.addFile(
                name,
                typeof data === 'string' ? Buffer.from(data) : data,
            );
        const target = path.join(directory, 'cases.zip');
        zip.writeZip(target);
        return target;
    };

    const fakeFileSize = (target: string, size: number): void => {
        const originalStat = fs.statSync;
        jest.spyOn(fs, 'statSync').mockImplementation(((name: fs.PathLike) => {
            const stat = originalStat(name);
            if (name.toString() === target)
                Object.defineProperty(stat, 'size', { value: size });
            return stat;
        }) as typeof fs.statSync);
    };

    const watchZipHandles = (closeOnError = false) => {
        const handles: { zip: yauzl.ZipFile; closed: boolean }[] = [];
        const open = yauzl.openPromise;
        jest.spyOn(yauzl, 'openPromise').mockImplementation(async (target, options) => {
            const zip = await open(target, options);
            const handle = { zip, closed: false };
            zip.once('close', () => { handle.closed = true; });
            if (closeOnError) zip.once('error', () => zip.close());
            handles.push(handle);
            return zip;
        });
        return handles;
    };

    const centralEntry = (data: Buffer, name: string): number => {
        const offset = data.lastIndexOf(Buffer.from(name)) - 46;
        expect(data.readUInt32LE(offset)).toBe(0x02014b50);
        return offset;
    };

    test('copies raw files asynchronously into cache without reading their contents into strings', async () => {
        const raw = Buffer.concat([Buffer.from([0xff, 0, 0x80]), Buffer.from('data\r\n'.repeat(500_000))]);
        const input = file('1.in', raw);
        const output = file('1.out', raw);
        const cache = path.join(directory, 'cache');
        jest.spyOn(fs, 'readFileSync').mockImplementation(() => { throw new Error('Synchronous data reads are forbidden'); });
        jest.spyOn(fs.promises, 'readFile').mockImplementation(() => { throw new Error('Whole-file data reads are forbidden'); });
        let ticks = 0;
        const timer = setInterval(() => ticks++, 0);
        let imported: Awaited<ReturnType<typeof cacheTestcaseDataFromPaths>>;
        try {
            imported = await cacheTestcaseDataFromPaths([input, output], cache);
        } finally {
            clearInterval(timer);
            jest.restoreAllMocks();
        }
        expect(ticks).toBeGreaterThan(0);
        expect(imported!.tests).toHaveLength(1);
        expect(fs.readFileSync(imported!.tests[0].inputFile).equals(raw)).toBe(true);
        expect(fs.readFileSync(imported!.tests[0].outputFile).equals(raw)).toBe(true);
        imported!.release();
        expect(path.dirname(imported!.tests[0].inputFile)).toBe(cache);
        expect(path.basename(imported!.tests[0].inputFile)).toMatch(/^\d{1,20}\.in$/);
        expect(path.basename(imported!.tests[0].outputFile)).toMatch(/^\d{1,20}\.out$/);
    });

    test('streams a large ZIP into cache without whole-file reads and closes it before returning', async () => {
        const raw = Buffer.concat([Buffer.from([0xff, 0, 0x80]), Buffer.alloc(6 * 1024 * 1024, 0x61)]);
        const selected = archive([['1.in', raw], ['1.out', raw]]);
        const handles = watchZipHandles();
        const syncRead = jest.spyOn(fs, 'readFileSync').mockImplementation(() => { throw new Error('Whole-file reads are forbidden'); });
        const asyncRead = jest.spyOn(fs.promises, 'readFile').mockImplementation(() => { throw new Error('Whole-file reads are forbidden'); });
        let ticks = 0;
        const timer = setInterval(() => ticks++, 0);
        let imported: Awaited<ReturnType<typeof cacheTestcaseDataFromPaths>>;
        try {
            imported = await cacheTestcaseDataFromPaths([selected], path.join(directory, 'cache'));
        } finally {
            clearInterval(timer);
            syncRead.mockRestore();
            asyncRead.mockRestore();
        }
        expect(ticks).toBeGreaterThan(0);
        expect(handles).toHaveLength(1);
        expect(handles[0].zip.isOpen).toBe(false);
        expect(handles[0].closed).toBe(true);
        expect(fs.readFileSync(imported!.tests[0].inputFile).equals(raw)).toBe(true);
        expect(fs.readFileSync(imported!.tests[0].outputFile).equals(raw)).toBe(true);
        await imported!.cleanup();
    }, 15000);

    test('writes ZIP entries one by one and cleans only newly imported cache files', async () => {
        const selected = archive([['2.in', Buffer.from([0, 0xff])], ['2.ans', 'answer'], ['1.in', 'first']]);
        const cache = path.join(directory, 'cache');
        mkdirSync(cache);
        writeFileSync(path.join(cache, '123.in'), 'existing');
        const imported = await cacheTestcaseDataFromPaths([selected], cache);
        expect(imported.tests.map((test) => test.sourceName)).toEqual(['1', '2']);
        expect(fs.readFileSync(imported.tests[0].outputFile)).toEqual(Buffer.alloc(0));
        expect(fs.readFileSync(imported.tests[1].inputFile)).toEqual(Buffer.from([0, 0xff]));
        await imported.cleanup();
        expect(fs.readdirSync(cache)).toEqual(['123.in']);
        expect(fs.existsSync(selected)).toBe(true);
    });

    test.each(['files', 'zip'])('rolls back a partially copied %s import without touching existing cache or source files', async kind => {
        const input = file('1.in', 'input');
        const output = file('1.out', 'output');
        const cache = path.join(directory, 'cache');
        mkdirSync(cache);
        writeFileSync(path.join(cache, '123.in'), 'existing');
        const handles = watchZipHandles();
        const selected = kind === 'zip' ? [archive([['1.in', 'input'], ['1.out', 'output']])] : [input, output];
        const open = fs.openSync;
        jest.spyOn(fs, 'openSync').mockImplementation((target, flags, mode) => {
            if (typeof target === 'string' && target.startsWith(cache) && target.endsWith('.out'))
                throw new Error('Simulated second file failure');
            return open(target, flags, mode);
        });
        await expect(cacheTestcaseDataFromPaths(selected, cache)).rejects.toThrow('second file failure');
        expect(fs.readdirSync(cache)).toEqual(['123.in']);
        expect(fs.readFileSync(input, 'utf8')).toBe('input');
        expect(fs.readFileSync(output, 'utf8')).toBe('output');
        if (kind === 'zip') expect(handles[0].closed).toBe(true);
    });

    test('cleanup attempts every new file and releases every pending reference after one unlink fails', async () => {
        const input = file('1.in', 'input');
        const output = file('1.out', 'output');
        const retain = parser.retainPendingTestcaseFile;
        const releases: jest.Mock[] = [];
        jest.spyOn(parser, 'retainPendingTestcaseFile').mockImplementation((cache, target) => {
            const stop = retain(cache, target);
            const release = jest.fn(stop);
            releases.push(release);
            return release;
        });
        const imported = await cacheTestcaseDataFromPaths([input, output], path.join(directory, 'cache'));
        const unlink = fs.promises.unlink;
        const failure = Object.assign(new Error('Simulated unlink failure'), { code: 'EACCES' });
        const remove = jest.spyOn(fs.promises, 'unlink').mockImplementation(async target => {
            if (target === imported.tests[0].inputFile) throw failure;
            return unlink(target);
        });
        await expect(imported.cleanup()).rejects.toBe(failure);
        expect(remove).toHaveBeenCalledTimes(2);
        expect(fs.existsSync(imported.tests[0].inputFile)).toBe(true);
        expect(fs.existsSync(imported.tests[0].outputFile)).toBe(false);
        expect(releases).toHaveLength(2);
        for (const release of releases) expect(release).toHaveBeenCalledTimes(1);
    });

    test('rejects a corrupted CRC after partial import and closes the archive without retaining cache data', async () => {
        const selected = archive([['1.in', 'first'], ['2.in', 'second']]);
        const data = fs.readFileSync(selected);
        const central = centralEntry(data, '2.in');
        const local = data.readUInt32LE(central + 42);
        const crc = (data.readUInt32LE(central + 16) ^ 1) >>> 0;
        data.writeUInt32LE(crc, central + 16);
        data.writeUInt32LE(crc, local + 14);
        fs.writeFileSync(selected, data);
        const cache = path.join(directory, 'cache');
        mkdirSync(cache);
        writeFileSync(path.join(cache, '123.in'), 'existing');
        const handles = watchZipHandles();
        await expect(cacheTestcaseDataFromPaths([selected], cache)).rejects.toThrow('CRC 校验失败');
        expect(handles[0].closed).toBe(true);
        expect(fs.readdirSync(cache)).toEqual(['123.in']);
        expect(fs.readFileSync(selected)).toEqual(data);
    });

    test.each(['entry', 'central directory'])('rejects a truncated ZIP %s without leaving imported files', async kind => {
        const selected = archive([['1.in', 'test input\n'.repeat(512)]]);
        let data = fs.readFileSync(selected);
        if (kind === 'entry') {
            const central = centralEntry(data, '1.in');
            const local = data.readUInt32LE(central + 42);
            const compressed = data.readUInt32LE(central + 20) - 2;
            data.writeUInt32LE(compressed, central + 20);
            data.writeUInt32LE(compressed, local + 18);
        } else data = data.subarray(0, data.length - 10);
        fs.writeFileSync(selected, data);
        const cache = path.join(directory, 'cache');
        const handles = watchZipHandles();
        await expect(cacheTestcaseDataFromPaths([selected], cache)).rejects.toThrow();
        expect(fs.existsSync(cache) ? fs.readdirSync(cache) : []).toEqual([]);
        for (const handle of handles) expect(handle.closed).toBe(true);
    });

    test('pairs recursively and sorts names naturally', () => {
        const nested = path.join(directory, 'cases');
        mkdirSync(nested);
        writeFileSync(path.join(nested, '10.in'), 'ten');
        writeFileSync(path.join(nested, '10.out'), 'TEN');
        writeFileSync(path.join(nested, '2.in'), 'two');
        writeFileSync(path.join(nested, '2.ans'), 'TWO');
        expect(readTestcasesFromPath(directory)).toEqual([
            { sourceName: 'cases/2', input: 'two', output: 'TWO' },
            { sourceName: 'cases/10', input: 'ten', output: 'TEN' },
        ]);
    });

    test('reads input/output text pairs from ZIP without extracting it', () => {
        const archive = path.join(directory, 'cases.zip');
        const zip = new AdmZip();
        zip.addFile('input1.txt', Buffer.from('a'));
        zip.addFile('output1.txt', Buffer.from('b'));
        zip.addFile('input2.txt', Buffer.from('c'));
        zip.writeZip(archive);
        expect(readTestcasesFromPath(archive)).toEqual([
            { sourceName: '1', input: 'a', output: 'b' },
            { sourceName: '2', input: 'c', output: '' },
        ]);
    });

    test.each(['directory', 'zip'])(
        'pairs short and bare aliases from a %s',
        (kind) => {
            const entries: [string, string][] = [
                ['Mixed.I', 'first'],
                ['mixed.O', 'FIRST'],
                ['input', 'second'],
                ['answer', 'SECOND'],
            ];
            const selected = kind === 'zip' ? archive(entries) : directory;
            if (kind === 'directory')
                for (const [name, data] of entries) file(name, data);
            expect(readTestcasesFromPath(selected)).toEqual([
                { sourceName: '1', input: 'second', output: 'SECOND' },
                { sourceName: 'Mixed', input: 'first', output: 'FIRST' },
            ]);
        },
    );

    test.each([
        ['directory', 'case.I', 'input', 'data.txt', 'output'],
        ['directory', 'case.O', 'output', 'data.txt', 'input'],
        ['zip', 'case.I', 'input', 'data.txt', 'output'],
        ['zip', 'case.O', 'output', 'data.txt', 'input'],
    ])(
        'infers the other role in a two-file %s using %s',
        (kind, known, knownData, unknown, unknownData) => {
            const entries: [string, string][] = [
                [known, knownData],
                [unknown, unknownData],
            ];
            const selected = kind === 'zip' ? archive(entries) : directory;
            if (kind === 'directory')
                for (const [name, data] of entries) file(name, data);
            expect(readTestcasesFromPath(selected)).toEqual([
                { sourceName: 'case', input: 'input', output: 'output' },
            ]);
        },
    );

    test.each(['directory', 'zip'])(
        'keeps two recognized inputs as separate cases in a %s',
        (kind) => {
            const entries: [string, string][] = [
                ['1.i', 'one'],
                ['2.IN', 'two'],
            ];
            const selected = kind === 'zip' ? archive(entries) : directory;
            if (kind === 'directory')
                for (const [name, data] of entries) file(name, data);
            expect(readTestcasesFromPath(selected)).toEqual([
                { sourceName: '1', input: 'one', output: '' },
                { sourceName: '2', input: 'two', output: '' },
            ]);
        },
    );

    test('does not infer unknown files when a container has more than two files', () => {
        file('1.i', 'one');
        file('data.txt', 'unknown');
        file('notes.txt', 'notes');
        expect(readTestcasesFromPath(directory)).toEqual([
            { sourceName: '1', input: 'one', output: '' },
        ]);
    });

    test('rejects duplicate roles with case-insensitive keys', () => {
        file('Case.I', 'one');
        file('case.IN', 'duplicate');
        expect(() => readTestcasesFromPath(directory)).toThrow(
            '测试点输入重复',
        );
    });

    test('orders two explicitly selected files by role without requiring matching names', () => {
        const outputPath = file('expected.O', 'out');
        const inputPath = file('data.I', 'in');
        expect(resolveTestcaseDataFiles([outputPath, inputPath])).toEqual({
            inputPath,
            outputPath,
        });
        expect(readTestcasesFromPaths([outputPath, inputPath])).toEqual([
            { sourceName: 'data', input: 'in', output: 'out' },
        ]);
    });

    test.each([
        ['case.I', 'input', 'data.txt', 'output'],
        ['case.O', 'output', 'data.txt', 'input'],
    ])(
        'infers an explicitly selected file using %s',
        (known, knownData, unknown, unknownData) => {
            const paths = [file(unknown, unknownData), file(known, knownData)];
            expect(readTestcasesFromPaths(paths)).toEqual([
                { sourceName: 'case', input: 'input', output: 'output' },
            ]);
        },
    );

    test('rejects explicitly selected files that cannot be paired', () => {
        const first = file('a.txt', 'a');
        const second = file('b.txt', 'b');
        expect(() => resolveTestcaseDataFiles([first, second])).toThrow(
            '无法识别输入和输出文件',
        );
        const input = file('1.in', 'in');
        const otherInput = file('2.input', 'in');
        expect(() => readTestcasesFromPaths([input, otherInput])).toThrow(
            '两个文件都被识别为输入',
        );
    });

    test('requires a container or two ordinary files', () => {
        const input = file('1.in', 'in');
        const zipPath = archive([['1.i', 'in']]);
        expect(() => readTestcasesFromPaths([input])).toThrow(
            '请选择测试点目录或 ZIP',
        );
        expect(() => resolveTestcaseDataFiles([input, zipPath])).toThrow(
            '请选择两个测试数据文件',
        );
        expect(() => resolveTestcaseDataFiles([input, directory])).toThrow(
            '请选择两个测试数据文件',
        );
        expect(() => readTestcasesFromPaths([])).toThrow(
            '请选择两个测试数据文件',
        );
        expect(() => readTestcasesFromPaths([input, input, input])).toThrow(
            '请选择两个测试数据文件',
        );
    });

    test.each(['directory', 'zip', 'files'])(
        'preserves original bytes when importing from %s',
        (kind) => {
            const input = Buffer.from([
                0xef, 0xbb, 0xbf, 0x00, 0xff, 0x0d, 0x0a,
            ]);
            const output = Buffer.from([0xfe, 0x80, 0x00, 0x0d, 0x0a]);
            let paths: string[];
            if (kind === 'zip')
                paths = [
                    archive([
                        ['1.I', input],
                        ['1.O', output],
                    ]),
                ];
            else {
                const inputPath = file('1.I', input);
                const outputPath = file('1.O', output);
                paths =
                    kind === 'files' ? [outputPath, inputPath] : [directory];
            }
            expect(readTestcaseDataFromPaths(paths)).toEqual([
                { sourceName: '1', input, output },
            ]);
        },
    );

    test('checks an inferred unknown file size before reading explicit files', () => {
        const input = file('1.i', 'in');
        const output = file('data.txt', 'out');
        fakeFileSize(output, 128 * 1024 * 1024 + 1);
        const read = jest.spyOn(fs, 'readFileSync');
        expect(() => readTestcaseDataFromPaths([input, output])).toThrow(
            '测试点文件过大',
        );
        expect(read).not.toHaveBeenCalled();
    });

    test('checks an inferred unknown directory file size before reading', () => {
        file('1.i', 'in');
        const output = file('data.txt', 'out');
        fakeFileSize(output, 128 * 1024 * 1024 + 1);
        const read = jest.spyOn(fs, 'readFileSync');
        expect(() => readTestcaseDataFromPaths([directory])).toThrow(
            '测试点文件过大',
        );
        expect(read).not.toHaveBeenCalled();
    });

    test('checks actual byte counts when the file grows after stat', () => {
        const input = file('1.i', 'in');
        const output = file('1.o', 'out');
        const oversized = Buffer.from('tiny');
        Object.defineProperty(oversized, 'length', {
            value: 128 * 1024 * 1024 + 1,
        });
        jest.spyOn(fs, 'readFileSync').mockReturnValueOnce(oversized);
        expect(() => readTestcaseDataFromPaths([input, output])).toThrow(
            '测试点文件过大',
        );
    });

    test('checks combined directory size before reading files', () => {
        for (let index = 0; index < 5; index++) file(`${index}.i`, 'input');
        const originalStat = fs.statSync;
        jest.spyOn(fs, 'statSync').mockImplementation(((name: fs.PathLike) => {
            const stat = originalStat(name);
            if (stat.isFile())
                Object.defineProperty(stat, 'size', {
                    value: 128 * 1024 * 1024,
                });
            return stat;
        }) as typeof fs.statSync);
        const read = jest.spyOn(fs, 'readFileSync');
        expect(() => readTestcaseDataFromPaths([directory])).toThrow(
            '测试点压缩包或目录过大',
        );
        expect(read).not.toHaveBeenCalled();
    });

    const forgedArchive = (field: 'size' | 'compressedSize', value: number) => {
        const zip = new AdmZip();
        zip.addFile('1.in', Buffer.from('test input\n'.repeat(512)));
        const data = zip.toBuffer();
        const central = data.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        data.writeUInt32LE(value, central + (field === 'size' ? 24 : 20));
        if (field === 'size') data.writeUInt32LE(value, 22);
        const archive = path.join(directory, 'malformed.zip');
        writeFileSync(archive, data);
        return archive;
    };

    test.each(['size', 'compressedSize'] as const)('rejects oversized ZIP %s metadata before opening data streams', async field => {
        const selected = forgedArchive(field, 128 * 1024 * 1024 + 1);
        const handles = watchZipHandles();
        const stream = jest.spyOn(yauzl.ZipFile.prototype, 'openReadStreamPromise');
        const cache = path.join(directory, 'cache');
        await expect(cacheTestcaseDataFromPaths([selected], cache)).rejects.toThrow('测试点文件过大');
        expect(stream).not.toHaveBeenCalled();
        expect(fs.existsSync(cache)).toBe(false);
        expect(handles[0].closed).toBe(true);
    });

    test('rejects combined expanded ZIP metadata before decompressing any entry', async () => {
        const entries: [string, string][] = Array.from({ length: 5 }, (_, index) => [`${index}.in`, 'test input\n'.repeat(128)]);
        const selected = archive(entries);
        const data = fs.readFileSync(selected);
        for (const [name] of entries) {
            const central = centralEntry(data, name);
            data.writeUInt32LE(128 * 1024 * 1024, central + 24);
            data.writeUInt32LE(128 * 1024 * 1024, data.readUInt32LE(central + 42) + 22);
        }
        fs.writeFileSync(selected, data);
        const handles = watchZipHandles();
        const stream = jest.spyOn(yauzl.ZipFile.prototype, 'openReadStreamPromise');
        await expect(cacheTestcaseDataFromPaths([selected], path.join(directory, 'cache'))).rejects.toThrow('压缩包或目录过大');
        expect(stream).not.toHaveBeenCalled();
        expect(handles[0].closed).toBe(true);
    });

    test('bounds ZIP metadata entry count before scanning or opening entries', async () => {
        const selected = archive([['1.in', 'input']]);
        const data = fs.readFileSync(selected);
        const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
        data.writeUInt16LE(10001, end + 8);
        data.writeUInt16LE(10001, end + 10);
        fs.writeFileSync(selected, data);
        const handles = watchZipHandles();
        const read = jest.spyOn(yauzl.ZipFile.prototype, 'eachEntry');
        const stream = jest.spyOn(yauzl.ZipFile.prototype, 'openReadStreamPromise');
        await expect(cacheTestcaseDataFromPaths([selected], path.join(directory, 'cache'))).rejects.toThrow('ZIP 条目过多');
        expect(read).not.toHaveBeenCalled();
        expect(stream).not.toHaveBeenCalled();
        expect(handles[0].closed).toBe(true);
    });

    test('closes the ZIP after a malformed central directory fails lazy enumeration', async () => {
        const selected = archive([['1.in', 'input']]);
        const data = fs.readFileSync(selected);
        data.writeUInt32LE(0, centralEntry(data, '1.in'));
        fs.writeFileSync(selected, data);
        const handles = watchZipHandles();
        await expect(cacheTestcaseDataFromPaths([selected], path.join(directory, 'cache'))).rejects.toThrow('ZIP 已损坏');
        expect(handles[0].closed).toBe(true);
    });

    test('waits for the close event when an error listener already requested archive closure', async () => {
        const selected = archive([['1.in', 'input']]);
        const data = fs.readFileSync(selected);
        data.writeUInt32LE(0, centralEntry(data, '1.in'));
        fs.writeFileSync(selected, data);
        const handles = watchZipHandles(true);
        await expect(cacheTestcaseDataFromPaths([selected], path.join(directory, 'cache'))).rejects.toThrow('ZIP 已损坏');
        expect(handles[0].zip.isOpen).toBe(false);
        expect(handles[0].closed).toBe(true);
    });

    test('rejects expanded data beyond its declared ZIP size and removes the partial cache file', async () => {
        const selected = forgedArchive('size', 0);
        const cache = path.join(directory, 'cache');
        const handles = watchZipHandles();
        await expect(cacheTestcaseDataFromPaths([selected], cache)).rejects.toThrow();
        expect(fs.readdirSync(cache)).toEqual([]);
        expect(handles[0].closed).toBe(true);
    });

    test('rejects compressed data that declares an empty output', () => {
        expect(() => readTestcasesFromPath(forgedArchive('size', 0))).toThrow();
    });

    test('rejects oversized compressed extents before decompressing a tiny ZIP', () => {
        expect(() =>
            readTestcasesFromPath(
                forgedArchive('compressedSize', 128 * 1024 * 1024 + 1),
            ),
        ).toThrow('测试点文件过大');
    });

    test('checks the inferred unknown ZIP file before decompressing it', () => {
        const zip = new AdmZip();
        zip.addFile('1.i', Buffer.from('input'));
        zip.addFile('data.txt', Buffer.from('output'));
        const data = zip.toBuffer();
        const central = data.lastIndexOf(Buffer.from('data.txt')) - 46;
        expect(data.subarray(central, central + 4)).toEqual(
            Buffer.from([0x50, 0x4b, 0x01, 0x02]),
        );
        data.writeUInt32LE(128 * 1024 * 1024 + 1, central + 20);
        const target = file('inferred.zip', data);
        expect(() => readTestcaseDataFromPaths([target])).toThrow(
            '测试点文件过大：data.txt',
        );
    });
});
