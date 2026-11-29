const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createReleaseBundle } = require('../create-release-bundle');
const { VSCODE_EXTENSION_ID, BROWSER_EXTENSION_ID, assertVsCodeIdentity, assertBrowserIdentity } = require('../upgrade-identity.cjs');
const AdmZip = require(
    require.resolve('adm-zip', {
        paths: [path.resolve(__dirname, '../../packages/vscode')],
    }),
);

function fixture(t) {
    const parent = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(parent, 'excph-release-test-'));
    t.after(() => {
        assert.equal(path.dirname(root), parent);
        assert.ok(path.basename(root).startsWith('excph-release-test-'));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const write = (file, data) => {
        const target = path.join(root, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, data);
    };
    const version = '1.0.0';
    const extensionManifest = { version, publisher: 'sserxhs', name: 'competitive-programming-helper' };
    write('packages/vscode/package.json', JSON.stringify(extensionManifest));
    write('packages/chrome/package.json', JSON.stringify({ version }));
    const key = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../packages/chrome/manifest-chrome.partial.json'), 'utf8')).key;
    const browserId = crypto
        .createHash('sha256')
        .update(Buffer.from(key, 'base64'))
        .digest('hex')
        .slice(0, 32)
        .replace(/[0-9a-f]/g, (digit) =>
            String.fromCharCode(97 + parseInt(digit, 16)),
        );
    const vsix = new AdmZip();
    vsix.addFile(
        'extension/package.json',
        Buffer.from(JSON.stringify(extensionManifest)),
    );
    vsix.addFile('extension/dist/window-broker.js', Buffer.from(browserId));
    write(
        'packages/vscode/competitive-programming-helper-1.0.0.vsix',
        vsix.toBuffer(),
    );
    const browser = new AdmZip();
    const manifest = JSON.stringify({ version, key });
    browser.addFile('manifest.json', Buffer.from(manifest));
    browser.addFile('background.js', Buffer.from('first'));
    write('packages/chrome/chrome/extension.zip', browser.toBuffer());
    write('packages/chrome/chrome/unpacked/manifest.json', manifest);
    write('packages/chrome/chrome/unpacked/background.js', 'first');
    for (const file of [
        'installer/windows/install.ps1',
        'installer/macos/安装.command',
        'installer/macos/install-macos.sh',
        'packages/protocol/LICENSE',
        'packages/chrome/LICENSE',
        'packages/chrome/third-party/PDFJS-LICENSE.txt',
        'packages/vscode/dist/frontend-THIRD-PARTY-NOTICES.txt',
        'packages/vscode/dist/backend-THIRD-PARTY-NOTICES.txt',
        'packages/chrome/dist/THIRD-PARTY-NOTICES.txt',
        'SOURCE.md',
        'LICENSE',
        'LICENSES.md',
        'packages/vscode/LICENSE',
        'packages/vscode/third-party/testlib-LICENSE.txt',
        'packages/vscode/third-party/testlib-NOTICE.txt',
        'packages/vscode/native/third-party/COPYING.MinGW-w64-runtime.txt',
        'packages/vscode/native/third-party/COPYING.RUNTIME.GCC.txt',
        'packages/vscode/native/third-party/COPYING3.GCC.txt',
        'packages/vscode/native/third-party/NOTICE.md',
        'UPSTREAM.md',
    ])
        write(file, 'fixture');
    return { root, write };
}

test('published identities remain compatible with settings and browser connections from previous versions', () => {
    assert.equal(VSCODE_EXTENSION_ID, 'sserxhs.competitive-programming-helper');
    assert.equal(BROWSER_EXTENSION_ID, 'fpholjkfoceemmplfgmofgbokdlnkaog');
    for (const version of ['0.1.0', '0.1.7', '1.0.0']) {
        assert.doesNotThrow(() => assertVsCodeIdentity({ publisher: 'sserxhs', name: 'competitive-programming-helper', version }));
    }
    assert.throws(() => assertVsCodeIdentity({ publisher: 'sserxhs', name: 'excph' }), /identity changed/);
    assert.throws(() => assertVsCodeIdentity({ publisher: 'other', name: 'competitive-programming-helper' }), /identity changed/);
    assert.throws(() => assertBrowserIdentity({ key: Buffer.from('new-browser-id').toString('base64') }), /identity changed/);
    assert.throws(() => assertBrowserIdentity({}), /identity changed/);
});

test('an identity-changing package is rejected before replacing a working release', (t) => {
    const { root, write } = fixture(t);
    const first = createReleaseBundle(root);
    const previous = fs.readFileSync(first.zipPath);
    write('packages/vscode/package.json', JSON.stringify({ version: '1.0.0', publisher: 'sserxhs', name: 'excph' }));
    assert.throws(() => createReleaseBundle(root), /identity changed/);
    assert.deepEqual(fs.readFileSync(first.zipPath), previous);
});

test('repeated releases keep unpacked paths, payload names and ZIP links unchanged', (t) => {
    const { root, write } = fixture(t);
    const first = createReleaseBundle(root);
    const loadedDirectory = fs.statSync(
        path.join(first.directory, 'chrome-unpacked'),
    ).ino;
    assert.equal(first.directory, path.join(root, 'release/exCPH'));
    assert.equal(first.zipPath, path.join(root, 'release/exCPH.zip'));
    // A new version must replace the existing directory and remove stale files.
    write('release/exCPH/chrome-unpacked/obsolete.js', 'old');
    write('packages/chrome/package.json', JSON.stringify({ version: '1.0.1' }));
    const manifest = JSON.parse(
        fs.readFileSync(
            path.join(root, 'packages/chrome/chrome/unpacked/manifest.json'),
        ),
    );
    manifest.version = '1.0.1';
    write(
        'packages/chrome/chrome/unpacked/manifest.json',
        JSON.stringify(manifest),
    );
    write('packages/chrome/chrome/unpacked/background.js', 'second');
    const browser = new AdmZip();
    browser.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
    browser.addFile('background.js', Buffer.from('second'));
    write('packages/chrome/chrome/extension.zip', browser.toBuffer());
    assert.deepEqual(createReleaseBundle(root), first);
    assert.equal(
        fs.statSync(path.join(first.directory, 'chrome-unpacked')).ino,
        loadedDirectory,
    );
    assert.equal(
        fs.readFileSync(
            path.join(first.directory, 'chrome-unpacked/background.js'),
            'utf8',
        ),
        'second',
    );
    assert.equal(
        fs.existsSync(
            path.join(first.directory, 'chrome-unpacked/obsolete.js'),
        ),
        false,
    );
    const zip = new AdmZip(first.zipPath);
    assert.ok(zip.getEntry('exCPH/excph-vscode.vsix'));
    assert.ok(zip.getEntry('exCPH/excph-browser-backend.zip'));
    assert.ok(zip.getEntry('exCPH/LICENSE-CHROME-MIT.txt'));
    assert.ok(zip.getEntry('exCPH/SOURCE.md'));
    assert.ok(zip.getEntry('exCPH/LICENSE'));
    assert.ok(zip.getEntry('exCPH/LICENSES.md'));
    const source = new AdmZip(zip.getEntry('exCPH/excph-source.zip').getData());
    assert.equal(JSON.parse(source.getEntry('exCPH-source/SOURCE-MANIFEST.json').getData()).browser, '1.0.1');
    assert.ok(source.getEntry('exCPH-source/packages/chrome/LICENSE'));
    for (const file of ['COPYING.MinGW-w64-runtime.txt', 'COPYING.RUNTIME.GCC.txt', 'COPYING3.GCC.txt', 'NOTICE.md']) {
        assert.equal(zip.readAsText(`exCPH/native-third-party/${file}`), 'fixture');
        assert.equal(source.readAsText(`exCPH-source/packages/vscode/native/third-party/${file}`), 'fixture');
    }
    assert.equal(source.getEntry('exCPH-source/packages/chrome/dist/THIRD-PARTY-NOTICES.txt'), null);
    assert.equal(
        JSON.parse(zip.getEntry('exCPH/.excph-release.json').getData()).browser,
        '1.0.1',
    );
    assert.ok(
        zip.getEntries().every((entry) => entry.entryName.startsWith('exCPH/')),
    );
    assert.ok(
        ((zip.getEntry('exCPH/安装.command').attr >>> 16) & 0o111) === 0o111,
    );
    assert.deepEqual(fs.readdirSync(path.join(root, 'release')).sort(), [
        'exCPH',
        'exCPH.zip',
    ]);
});

test('failed publication restores the previous ZIP and extension directory', (t) => {
    const { root } = fixture(t);
    const first = createReleaseBundle(root);
    const original = fs.readFileSync(first.zipPath);
    const rename = fs.renameSync;
    fs.renameSync = (source, destination) => {
        if (
            source.includes('.exCPH-stage-') &&
            path.basename(source) === 'exCPH.zip'
        )
            throw new Error('simulated publication failure');
        return rename(source, destination);
    };
    try {
        assert.throws(
            () => createReleaseBundle(root),
            /simulated publication failure/,
        );
    } finally {
        fs.renameSync = rename;
    }
    assert.deepEqual(fs.readFileSync(first.zipPath), original);
    assert.equal(
        fs.readFileSync(
            path.join(first.directory, 'chrome-unpacked/background.js'),
            'utf8',
        ),
        'first',
    );
    assert.deepEqual(fs.readdirSync(path.join(root, 'release')).sort(), [
        'exCPH',
        'exCPH.zip',
    ]);
});
