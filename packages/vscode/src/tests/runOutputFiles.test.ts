import crypto from 'crypto';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import {
    createRunOutputFile,
    deleteRunOutputFile,
    disposeRunOutputFiles,
} from '../utils/runOutputFiles';

describe('Source-local run output ownership', () => {
    let directory: string;
    let srcPath: string;
    beforeEach(() => {
        directory = mkdtempSync(path.join(tmpdir(), 'excph-output-files-'));
        srcPath = path.join(directory, 'main.cpp');
        globalThis.logger = { error: jest.fn() };
    });
    afterEach(() => {
        jest.restoreAllMocks();
        disposeRunOutputFiles();
        rmSync(directory, { recursive: true, force: true });
    });

    const linkDirectory = (target: string, link: string) =>
        symlinkSync(
            target,
            link,
            process.platform === 'win32' ? 'junction' : 'dir',
        );

    test('creates short independent outputs beside the source and removes only the empty output directory', () => {
        const first = createRunOutputFile(srcPath);
        const second = createRunOutputFile(srcPath);
        expect(path.dirname(first)).toBe(path.join(directory, '.cph', 'o'));
        expect(path.basename(first)).toMatch(/^[a-f0-9]{16}\.out$/);
        expect(second).not.toBe(first);
        if (process.platform !== 'win32') {
            expect(statSync(first).mode & 0o777).toBe(0o600);
            expect(statSync(path.dirname(first)).mode & 0o777).toBe(0o700);
        }
        deleteRunOutputFile(first);
        expect(existsSync(second)).toBe(true);
        disposeRunOutputFiles();
        expect(existsSync(second)).toBe(false);
        expect(existsSync(path.dirname(first))).toBe(false);
        expect(existsSync(path.join(directory, '.cph'))).toBe(true);
        expect(() => disposeRunOutputFiles()).not.toThrow();
    });

    test('cleans outputs across source directories', () => {
        const roots = ['first', 'second'].map((name) =>
            path.join(directory, name),
        );
        const files = roots.map((root) => {
            mkdirSync(root);
            return createRunOutputFile(path.join(root, 'main.cpp'));
        });
        disposeRunOutputFiles();
        for (const file of files) {
            expect(existsSync(file)).toBe(false);
            expect(existsSync(path.dirname(file))).toBe(false);
        }
    });

    test('preserves unrelated output and testcase files', () => {
        const owned = createRunOutputFile(srcPath);
        const unowned = path.join(path.dirname(owned), 'saved.out');
        const testcase = path.join(directory, '.cph', 'testcase.in');
        writeFileSync(unowned, 'user output');
        writeFileSync(testcase, 'user testcase');
        deleteRunOutputFile(unowned);
        disposeRunOutputFiles();
        expect(existsSync(owned)).toBe(false);
        expect(readFileSync(unowned, 'utf8')).toBe('user output');
        expect(readFileSync(testcase, 'utf8')).toBe('user testcase');
        expect(globalThis.logger.error).not.toHaveBeenCalled();
    });

    test('exclusive creation preserves a colliding user filename', () => {
        const outputDirectory = path.join(directory, '.cph', 'o');
        mkdirSync(outputDirectory, { recursive: true });
        const existing = path.join(outputDirectory, `${'00'.repeat(8)}.out`);
        writeFileSync(existing, 'user output');
        jest.spyOn(crypto, 'randomBytes').mockReturnValueOnce(
            Buffer.alloc(8) as never,
        );
        const owned = createRunOutputFile(srcPath);
        expect(owned).not.toBe(existing);
        disposeRunOutputFiles();
        expect(readFileSync(existing, 'utf8')).toBe('user output');
    });

    test('preserves a user file that replaces an owned filename', () => {
        const file = createRunOutputFile(srcPath);
        const saved = path.join(path.dirname(file), 'saved.out');
        renameSync(file, saved);
        writeFileSync(file, 'user replacement');
        disposeRunOutputFiles();
        expect(readFileSync(file, 'utf8')).toBe('user replacement');
        expect(existsSync(saved)).toBe(true);
    });

    test.each(['.cph', 'o'])('rejects a linked %s directory', (name) => {
        const target = path.join(directory, 'linked-target');
        mkdirSync(target);
        const parent = path.join(directory, '.cph');
        if (name === 'o') mkdirSync(parent);
        const link = name === '.cph' ? parent : path.join(parent, 'o');
        linkDirectory(target, link);
        expect(() => createRunOutputFile(srcPath)).toThrow('普通目录');
        expect(existsSync(path.join(target, 'o'))).toBe(false);
    });

    test.each(['.cph', 'o'])(
        'preserves data when %s becomes a link before cleanup',
        (name) => {
            const file = createRunOutputFile(srcPath);
            const parent = path.join(directory, '.cph');
            const replaced = name === '.cph' ? parent : path.dirname(file);
            const saved = path.join(directory, 'saved-directory');
            renameSync(replaced, saved);
            const target = path.join(directory, 'linked-target');
            const outputTarget =
                name === '.cph' ? path.join(target, 'o') : target;
            mkdirSync(outputTarget, { recursive: true });
            const unowned = path.join(outputTarget, path.basename(file));
            writeFileSync(unowned, 'user output');
            linkDirectory(target, replaced);
            disposeRunOutputFiles();
            expect(readFileSync(unowned, 'utf8')).toBe('user output');
            expect(
                existsSync(
                    path.join(
                        saved,
                        name === '.cph' ? 'o' : '',
                        path.basename(file),
                    ),
                ),
            ).toBe(true);
        },
    );

    test.each(['.cph', 'o'])('rejects a non-directory %s path', (name) => {
        const parent = path.join(directory, '.cph');
        if (name === 'o') mkdirSync(parent);
        const filename = name === '.cph' ? parent : path.join(parent, 'o');
        writeFileSync(filename, 'user file');
        expect(() => createRunOutputFile(srcPath)).toThrow('普通目录');
        expect(readFileSync(filename, 'utf8')).toBe('user file');
    });
});
