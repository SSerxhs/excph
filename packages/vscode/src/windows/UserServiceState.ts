import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

export const userServiceDirectory = (home = os.homedir()): string =>
    path.join(home, '.excph', 'service');

export class UserServiceState {
    readonly secretFile: string;
    readonly browserTokenFile: string;

    constructor(readonly directory = userServiceDirectory()) {
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
        this.secretFile = path.join(directory, 'window-broker.secret');
        this.browserTokenFile = path.join(
            directory,
            'browser-authorization.json',
        );
    }

    async registrationSecret(): Promise<string> {
        try {
            await fs.promises.writeFile(
                this.secretFile,
                crypto.randomBytes(32).toString('hex'),
                { flag: 'wx', mode: 0o600 },
            );
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        for (let attempt = 0; attempt < 10; attempt++) {
            const secret = await fs.promises.readFile(this.secretFile, 'utf8');
            if (/^[a-f0-9]{64}$/.test(secret)) return secret;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('exCPH 本机服务注册凭据无效。');
    }

    browserTokenHash(): string | undefined {
        let contents: string;
        try {
            contents = fs.readFileSync(this.browserTokenFile, 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                return undefined;
            throw error;
        }
        let record: unknown;
        try {
            record = JSON.parse(contents);
        } catch {
            throw new Error('exCPH 本机服务授权文件无效。');
        }
        if (
            !record ||
            typeof record !== 'object' ||
            !('version' in record) ||
            record.version !== 1 ||
            !('tokenHash' in record) ||
            (record.tokenHash !== null &&
                (typeof record.tokenHash !== 'string' ||
                    !/^[a-f0-9]{64}$/.test(record.tokenHash)))
        )
            throw new Error('exCPH 本机服务授权文件无效。');
        return record.tokenHash ?? undefined;
    }

    setBrowserTokenHash(tokenHash: string | undefined): void {
        if (tokenHash !== undefined && !/^[a-f0-9]{64}$/.test(tokenHash))
            throw new Error('exCPH 浏览器授权信息无效。');
        const temporary = `${this.browserTokenFile}.${crypto.randomUUID()}.tmp`;
        try {
            fs.writeFileSync(
                temporary,
                JSON.stringify({ version: 1, tokenHash: tokenHash ?? null }),
                { flag: 'wx', mode: 0o600 },
            );
            fs.renameSync(temporary, this.browserTokenFile);
        } finally {
            fs.rmSync(temporary, { force: true });
        }
    }

    watchBrowserToken(
        changed: () => void,
        failed: (error: Error) => void,
    ): fs.FSWatcher {
        const watcher = fs.watch(
            this.directory,
            { persistent: false },
            (_event, filename) => {
                if (
                    !filename ||
                    filename.toString() === path.basename(this.browserTokenFile)
                )
                    changed();
            },
        );
        watcher.on('error', failed);
        return watcher;
    }
}
