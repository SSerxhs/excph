const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { findBrowser, verifyWebviewLayout } = require('../verify-webview-layout.cjs');

const root = path.resolve(__dirname, '../..');
const browser = '/usr/bin/chromium';
const artifacts = [
    'packages/vscode/dist/frontend.module.js',
    'packages/vscode/dist/app.css',
    'packages/vscode/dist/extension.js',
].map((file) => path.join(root, file));

function filesystem(files, { directories = [], denied = [] } = {}) {
    return {
        statSync(file) {
            if (!files.includes(file) && !directories.includes(file))
                throw Object.assign(new Error('Missing fixture file'), { code: 'ENOENT' });
            return { isFile: () => files.includes(file), size: 1 };
        },
        accessSync(file) {
            if (denied.includes(file)) throw new Error('Not executable');
        },
    };
}

function gateOptions(run, fileSystem = filesystem([...artifacts, browser])) {
    return {
        projectRoot: root,
        env: { PATH: '/usr/bin', EXCPH_BROWSER_EXECUTABLE: browser },
        platform: 'linux',
        fileSystem,
        run,
    };
}

test('explicit browser takes precedence and an invalid override cannot silently fall back', () => {
    const explicit = '/opt/browser/chrome';
    const fileSystem = filesystem([explicit, browser]);
    assert.equal(findBrowser({
        env: { EXCPH_BROWSER_EXECUTABLE: explicit, PATH: '/usr/bin' },
        platform: 'linux', fileSystem,
    }), explicit);
    assert.throws(() => findBrowser({
        env: { EXCPH_BROWSER_EXECUTABLE: '/missing/browser', PATH: '/usr/bin' },
        platform: 'linux', fileSystem,
    }), /EXCPH_BROWSER_EXECUTABLE.*不可执行/);
});

test('Windows finds standard Chrome and Edge installations, including per-user installs', () => {
    const env = {
        ProgramFiles: 'C:\\Program Files',
        'ProgramFiles(x86)': 'C:\\Program Files (x86)',
        LOCALAPPDATA: 'C:\\browser-fixture',
    };
    const chrome = path.win32.join(env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
    const edge = path.win32.join(env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe');
    const local = path.win32.join(env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
    for (const available of [chrome, edge, local]) {
        assert.equal(findBrowser({ env, platform: 'win32', fileSystem: filesystem([available]) }), available);
    }
    assert.equal(findBrowser({
        env, platform: 'win32', fileSystem: filesystem([edge], { directories: [chrome] }),
    }), edge);
});

test('macOS finds a standard application bundle', () => {
    const executable = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    assert.equal(findBrowser({
        env: {}, platform: 'darwin', fileSystem: filesystem([executable]),
    }), executable);
});

test('Linux checks PATH and ignores non-executable browser files', () => {
    const chrome = '/usr/local/bin/google-chrome';
    assert.equal(findBrowser({
        env: { PATH: '/usr/bin:/usr/local/bin' }, platform: 'linux',
        fileSystem: filesystem([browser, chrome], { denied: [browser] }),
    }), chrome);
});

test('a missing browser fails the gate before starting any browser test', () => {
    let called = false;
    const options = gateOptions(() => { called = true; }, filesystem(artifacts));
    options.env = { PATH: '/missing' };
    assert.throws(() => verifyWebviewLayout(options), /未找到.*布局验证不可跳过/);
    assert.equal(called, false);
});

test('each missing build artifact fails before starting the browser test', () => {
    for (const missing of artifacts) {
        let called = false;
        assert.throws(() => verifyWebviewLayout(gateOptions(
            () => { called = true; },
            filesystem([...artifacts.filter((file) => file !== missing), browser]),
        )), /缺少构建产物/);
        assert.equal(called, false);
    }
});

test('the gate runs the real browser suite synchronously with bounded execution and hidden Windows processes', () => {
    let calls = 0;
    assert.equal(verifyWebviewLayout(gateOptions((command, args, options) => {
        calls++;
        assert.equal(command, process.execPath);
        assert.deepEqual(args, [path.join(root, 'packages/vscode/src/tests/browser/outputFields.cjs')]);
        assert.equal(options.cwd, root);
        assert.equal(options.env.EXCPH_BROWSER_EXECUTABLE, browser);
        assert.equal(options.stdio, 'inherit');
        assert.equal(options.windowsHide, true);
        assert.equal(options.timeout, 180000);
        return { status: 0 };
    })), 0);
    assert.equal(calls, 1);
});

test('browser test failure exit codes propagate to packaging', () => {
    assert.throws(() => verifyWebviewLayout(gateOptions(() => ({ status: 37 }))),
        (error) => error.exitCode === 37 && /退出码 37/.test(error.message));
});

test('timeout, process signals and startup errors all fail packaging', () => {
    for (const result of [
        { status: null, error: Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT' }) },
        { status: null, signal: 'SIGTERM' },
        { status: null, error: Object.assign(new Error('Cannot spawn'), { code: 'ENOENT' }) },
    ]) {
        assert.throws(() => verifyWebviewLayout(gateOptions(() => result)),
            (error) => error.exitCode === 1);
    }
});

test('standard package commands require a successful layout gate before creating archives', () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const gate = 'node tools/verify-webview-layout.cjs';
    assert.equal(scripts['test:browser'], gate);
    const gateCommand = 'corepack pnpm run test:browser';
    const packageSteps = scripts['package:artifacts'].split(' && ');
    assert.equal(packageSteps[0], 'corepack pnpm run build');
    assert.equal(packageSteps[1], gateCommand);
    assert.ok(packageSteps.slice(2).some((step) => step.includes('--filter competitive-programming-helper package')));
    assert.deepEqual(scripts['bundle:release'].split(' && '), [gateCommand, 'node tools/create-release-bundle.js']);
});
