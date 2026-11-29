const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const browserTest = 'packages/vscode/src/tests/browser/outputFields.cjs';
const requiredArtifacts = [
    'packages/vscode/dist/frontend.module.js',
    'packages/vscode/dist/app.css',
    'packages/vscode/dist/extension.js',
];

function executable(file, platform, fileSystem) {
    try {
        if (!fileSystem.statSync(file).isFile()) return false;
        if (platform !== 'win32') fileSystem.accessSync(file, fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

function findBrowser({
    env = process.env,
    platform = process.platform,
    fileSystem = fs,
    cwd = process.cwd(),
} = {}) {
    const paths = platform === 'win32' ? path.win32 : path.posix;
    const explicit = env.EXCPH_BROWSER_EXECUTABLE?.trim();
    if (explicit) {
        const selected = paths.resolve(cwd, explicit);
        if (executable(selected, platform, fileSystem)) return selected;
        throw new Error('EXCPH_BROWSER_EXECUTABLE 指定的浏览器不可执行；布局验证未通过。');
    }

    const candidates = [];
    if (platform === 'win32') {
        for (const directory of [env.ProgramFiles, env['ProgramFiles(x86)']]) {
            if (!directory) continue;
            candidates.push(
                paths.join(directory, 'Google', 'Chrome', 'Application', 'chrome.exe'),
                paths.join(directory, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            );
        }
        if (env.LOCALAPPDATA) {
            candidates.push(
                paths.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
                paths.join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            );
        }
    } else {
        if (platform === 'darwin') {
            candidates.push(
                '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
                '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
                '/Applications/Chromium.app/Contents/MacOS/Chromium',
            );
        }
        for (const directory of (env.PATH || '').split(paths.delimiter)) {
            if (!directory) continue;
            for (const name of [
                'chromium',
                'chromium-browser',
                'google-chrome',
                'google-chrome-stable',
                'microsoft-edge',
                'microsoft-edge-stable',
            ]) candidates.push(paths.resolve(cwd, directory, name));
        }
    }
    for (const candidate of new Set(candidates)) {
        if (executable(candidate, platform, fileSystem)) return candidate;
    }
    throw new Error(
        '未找到 Chrome、Edge 或 Chromium；安装浏览器或设置 EXCPH_BROWSER_EXECUTABLE 后重新打包。布局验证不可跳过。',
    );
}

function verificationError(message, exitCode = 1) {
    const error = new Error(message);
    error.exitCode = exitCode;
    return error;
}

function verifyWebviewLayout({
    projectRoot = root,
    env = process.env,
    platform = process.platform,
    fileSystem = fs,
    run = spawnSync,
    timeoutMs = 180000,
} = {}) {
    for (const artifact of requiredArtifacts) {
        try {
            const stat = fileSystem.statSync(path.join(projectRoot, artifact));
            if (!stat.isFile() || stat.size === 0) throw new Error('Empty artifact');
        } catch {
            throw verificationError(`缺少构建产物 ${artifact}；请先构建，布局验证不可跳过。`);
        }
    }
    const browser = findBrowser({ env, platform, fileSystem, cwd: projectRoot });
    const result = run(process.execPath, [path.join(projectRoot, browserTest)], {
        cwd: projectRoot,
        env: { ...env, EXCPH_BROWSER_EXECUTABLE: browser },
        stdio: 'inherit',
        windowsHide: true,
        timeout: timeoutMs,
    });
    if (result.error) {
        const message = result.error.code === 'ETIMEDOUT'
            ? `真实浏览器布局验证超过 ${timeoutMs / 1000} 秒；打包已中止。`
            : `真实浏览器布局验证无法执行：${result.error.message}`;
        throw verificationError(message);
    }
    if (result.status !== 0) {
        const reason = result.signal ? `信号 ${result.signal}` : `退出码 ${result.status}`;
        throw verificationError(
            `真实浏览器布局验证失败（${reason}）；打包已中止。`,
            Number.isInteger(result.status) && result.status > 0 ? result.status : 1,
        );
    }
    return 0;
}

if (require.main === module) {
    try {
        process.exitCode = verifyWebviewLayout();
    } catch (error) {
        console.error(error.message);
        process.exitCode = error.exitCode || 1;
    }
}

module.exports = { findBrowser, verifyWebviewLayout };
