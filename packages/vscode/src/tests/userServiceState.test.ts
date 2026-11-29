import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import {
    UserServiceState,
    userServiceDirectory,
} from '../windows/UserServiceState';

describe('System-user service credentials', () => {
    let directory: string;
    let state: UserServiceState;
    const watchers: fs.FSWatcher[] = [];
    const hash = (text: string) =>
        crypto.createHash('sha256').update(text).digest('hex');

    beforeEach(() => {
        directory = fs.mkdtempSync(
            path.join(os.tmpdir(), 'excph-user-service-'),
        );
        state = new UserServiceState(userServiceDirectory(directory));
    });
    afterEach(() => {
        jest.restoreAllMocks();
        for (const watcher of watchers.splice(0)) watcher.close();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    test('concurrent windows share one registration key, without Profile storage', async () => {
        const states = Array.from(
            { length: 8 },
            () => new UserServiceState(state.directory),
        );
        const keys = await Promise.all(
            states.map((item) => item.registrationSecret()),
        );
        expect(new Set(keys).size).toBe(1);
        expect(keys[0]).toMatch(/^[a-f0-9]{64}$/);
        expect(state.directory).toBe(path.join(directory, '.excph', 'service'));
        const otherUser = new UserServiceState(
            userServiceDirectory(path.join(directory, 'other-user')),
        );
        expect(await otherUser.registrationSecret()).not.toBe(keys[0]);
    });

    test('authorization persists only the hash and revocation survives reopening', () => {
        const token = 'fixture-browser-token-never-written';
        state.setBrowserTokenHash(hash(token));
        const another = new UserServiceState(state.directory);
        expect(another.browserTokenHash()).toBe(hash(token));
        expect(fs.readFileSync(state.browserTokenFile, 'utf8')).not.toContain(
            token,
        );
        another.setBrowserTokenHash(undefined);
        expect(
            new UserServiceState(state.directory).browserTokenHash(),
        ).toBeUndefined();
        expect(
            JSON.parse(fs.readFileSync(state.browserTokenFile, 'utf8')),
        ).toEqual({
            version: 1,
            tokenHash: null,
        });
    });

    test.each(['not-json', '{}', '{"version":1,"tokenHash":"invalid"}'])(
        'invalid persisted authorization is reported instead of accepted: %s',
        (contents) => {
            fs.writeFileSync(state.browserTokenFile, contents);
            expect(() => state.browserTokenHash()).toThrow(
                'exCPH 本机服务授权文件无效',
            );
        },
    );

    test('a failed replacement preserves the old authorization and removes its temporary file', () => {
        state.setBrowserTokenHash(hash('original'));
        jest.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
            throw Object.assign(new Error('Fixture rename denied'), {
                code: 'EACCES',
            });
        });
        expect(() => state.setBrowserTokenHash(hash('replacement'))).toThrow(
            'Fixture rename denied',
        );
        expect(state.browserTokenHash()).toBe(hash('original'));
        expect(fs.readdirSync(state.directory)).toEqual([
            'browser-authorization.json',
        ]);
        expect(() => state.setBrowserTokenHash('invalid')).toThrow(
            'exCPH 浏览器授权信息无效',
        );
    });

    test('another extension-host process updates the shared authorization watcher', async () => {
        const targetHash = hash('another-process');
        let resolve!: () => void;
        let reject!: (error: Error) => void;
        const changed = new Promise<void>((done, failed) => {
            resolve = done;
            reject = failed;
        });
        const timer = setTimeout(
            () => reject(new Error('Authorization change was not observed')),
            3000,
        );
        watchers.push(
            state.watchBrowserToken(() => {
                if (state.browserTokenHash() === targetHash) resolve();
            }, reject),
        );
        try {
            const result = spawnSync(
                process.execPath,
                [
                    '-e',
                    'const {UserServiceState}=require(process.argv[1]); new UserServiceState(process.argv[2]).setBrowserTokenHash(process.argv[3]);',
                    path.resolve(
                        __dirname,
                        '..',
                        'windows',
                        'UserServiceState.js',
                    ),
                    state.directory,
                    targetHash,
                ],
                { encoding: 'utf8', timeout: 5000, windowsHide: true },
            );
            expect(result.error).toBeUndefined();
            expect(result.stderr).toBe('');
            expect(result.status).toBe(0);
            await changed;
        } finally {
            clearTimeout(timer);
        }
    });
});
