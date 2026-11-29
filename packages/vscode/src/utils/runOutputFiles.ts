import {
    closeSync,
    fstatSync,
    lstatSync,
    mkdirSync,
    openSync,
    rmdirSync,
    unlinkSync,
} from 'fs';
import type { Stats } from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';

type EntryIdentity = Pick<Stats, 'dev' | 'ino'>;
type OutputDirectory = {
    parent: EntryIdentity;
    directory: EntryIdentity;
};
type OwnedFile = {
    identity: EntryIdentity;
    directory: OutputDirectory;
};

const outputDirectories = new Map<string, OutputDirectory>();
const ownedFiles = new Map<string, OwnedFile>();

const ensureDirectory = (directory: string): EntryIdentity => {
    try {
        mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const entry = lstatSync(directory);
    if (entry.isSymbolicLink() || !entry.isDirectory())
        throw new Error('运行输出目录必须是普通目录，不能使用链接。');
    return { dev: entry.dev, ino: entry.ino };
};

const sameEntry = (
    filename: string,
    identity: EntryIdentity,
    directory: boolean,
): boolean => {
    try {
        const entry = lstatSync(filename);
        return (
            !entry.isSymbolicLink() &&
            (directory ? entry.isDirectory() : entry.isFile()) &&
            entry.dev === identity.dev &&
            entry.ino === identity.ino
        );
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
};

const sameDirectory = (directory: string, identity: OutputDirectory): boolean =>
    sameEntry(path.dirname(directory), identity.parent, true) &&
    sameEntry(directory, identity.directory, true);

const deleteEmptyOutputDirectory = (directory: string): void => {
    const identity = outputDirectories.get(directory);
    if (
        !identity ||
        Array.from(ownedFiles.keys()).some(
            (file) => path.dirname(file) === directory,
        )
    )
        return;
    try {
        if (sameDirectory(directory, identity)) rmdirSync(directory);
        outputDirectories.delete(directory);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST')
            outputDirectories.delete(directory);
        else globalThis.logger?.error?.('无法清理运行输出目录', error);
    }
};

/** Result files belong to the extension session, independently of compilation. */
export const createRunOutputFile = (srcPath: string): string => {
    const parent = path.resolve(path.dirname(srcPath), '.cph');
    const directory = path.join(parent, 'o');
    const identity = {
        parent: ensureDirectory(parent),
        directory: ensureDirectory(directory),
    };
    if (!sameDirectory(directory, identity))
        throw new Error('运行输出目录已变更，无法创建输出文件。');
    outputDirectories.set(directory, identity);
    for (let attempt = 0; attempt < 8; attempt++) {
        const file = path.join(
            directory,
            `${randomBytes(8).toString('hex')}.out`,
        );
        let descriptor: number;
        try {
            descriptor = openSync(file, 'wx', 0o600);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
            throw error;
        }
        const entry = fstatSync(descriptor);
        const owned = {
            identity: { dev: entry.dev, ino: entry.ino },
            directory: identity,
        };
        ownedFiles.set(file, owned);
        try {
            closeSync(descriptor);
        } catch (error) {
            deleteRunOutputFile(file);
            throw error;
        }
        return file;
    }
    throw new Error('无法生成运行输出文件名。');
};

/** Never delete a testcase, an editor file, or another session's result. */
export const deleteRunOutputFile = (file: string | undefined): void => {
    if (!file) return;
    const owned = ownedFiles.get(file);
    if (!owned) return;
    const directory = path.dirname(file);
    try {
        if (
            sameDirectory(directory, owned.directory) &&
            sameEntry(file, owned.identity, false)
        )
            unlinkSync(file);
        ownedFiles.delete(file);
        deleteEmptyOutputDirectory(directory);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
            ownedFiles.delete(file);
        else globalThis.logger?.error?.('无法清理运行输出文件', error);
    }
};

export const disposeRunOutputFiles = (): void => {
    for (const file of ownedFiles.keys()) deleteRunOutputFile(file);
    for (const directory of outputDirectories.keys())
        deleteEmptyOutputDirectory(directory);
};

process.once('exit', disposeRunOutputFiles);
