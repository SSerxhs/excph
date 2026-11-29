const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { execFileSync } = require('child_process');
const { auditArchive } = require('./release-hygiene.cjs');
const { createSourceBundle } = require('./create-source-bundle.cjs');
const { assertVsCodeIdentity, assertBrowserIdentity } = require('./upgrade-identity.cjs');
const admZipPath = require.resolve('adm-zip', {
    paths: [path.resolve(__dirname, '../packages/vscode')],
});
const AdmZip = require(admZipPath);
const { crc32 } = require(path.join(path.dirname(admZipPath), 'util'));

function createReleaseBundle(root = path.resolve(__dirname, '..')) {
    root = path.resolve(root);
    const vscodeManifest = JSON.parse(
        fs.readFileSync(path.join(root, 'packages/vscode/package.json')),
    );
    assertVsCodeIdentity(vscodeManifest);
    const vscode = vscodeManifest.version;
    const browser = JSON.parse(
        fs.readFileSync(path.join(root, 'packages/chrome/package.json')),
    ).version;
    const name = 'exCPH';
    const releaseRoot = path.resolve(root, 'release');
    const destination = path.join(releaseRoot, name);
    const zipPath = path.join(releaseRoot, `${name}.zip`);
    const marker = '.excph-release.json';
    fs.mkdirSync(releaseRoot, { recursive: true });
    if (fs.lstatSync(releaseRoot).isSymbolicLink())
        throw new Error('Release directory cannot be a link.');
    for (const file of [destination, zipPath]) {
        if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())
            throw new Error(`Release target cannot be a link: ${file}`);
    }
    if (
        fs.existsSync(destination) &&
        JSON.parse(fs.readFileSync(path.join(destination, marker))).bundle !==
            name
    )
        throw new Error('Existing release directory is not an exCPH bundle.');
    if (fs.existsSync(zipPath)) {
        const existing = new AdmZip(zipPath).getEntry(`${name}/${marker}`);
        if (!existing || JSON.parse(existing.getData()).bundle !== name)
            throw new Error('Existing ZIP is not an exCPH bundle.');
    }
    const vsix = path.join(
        root,
        'packages/vscode',
        `competitive-programming-helper-${vscode}.vsix`,
    );
    const packed = JSON.parse(
        execFileSync('tar', ['-xOf', vsix, 'extension/package.json'], {
            encoding: 'utf8',
            windowsHide: true,
        }),
    );
    assertVsCodeIdentity(packed);
    if (packed.version !== vscode) throw new Error('VSIX version mismatch.');
    const browserArchive = path.join(
        root,
        'packages/chrome/chrome/extension.zip',
    );
    const browserManifest = JSON.parse(
        execFileSync('tar', ['-xOf', browserArchive, 'manifest.json'], {
            encoding: 'utf8',
            windowsHide: true,
        }),
    );
    const unpackedManifest = JSON.parse(
        fs.readFileSync(
            path.join(root, 'packages/chrome/chrome/unpacked/manifest.json'),
        ),
    );
    assertBrowserIdentity(browserManifest);
    assertBrowserIdentity(unpackedManifest);
    if (
        browserManifest.version !== browser ||
        unpackedManifest.version !== browser
    )
        throw new Error('Browser package version mismatch.');
    const browserId = crypto
        .createHash('sha256')
        .update(Buffer.from(browserManifest.key || '', 'base64'))
        .digest('hex')
        .slice(0, 32)
        .replace(/[0-9a-f]/g, (digit) =>
            String.fromCharCode(97 + parseInt(digit, 16)),
        );
    const brokerBundle = execFileSync(
        'tar',
        ['-xOf', vsix, 'extension/dist/window-broker.js'],
        { encoding: 'utf8', windowsHide: true },
    );
    if (
        !browserManifest.key ||
        unpackedManifest.key !== browserManifest.key ||
        !brokerBundle.includes(browserId)
    )
        throw new Error(
            'Browser extension identity does not match the VS Code broker.',
        );
    const stage = fs.mkdtempSync(path.join(releaseRoot, '.exCPH-stage-'));
    const directory = path.join(stage, name);
    const stagedZip = path.join(stage, `${name}.zip`);
    const backup = path.join(stage, 'previous');
    const backupZip = path.join(stage, 'previous.zip');
    let cleanup = true;
    try {
        fs.mkdirSync(directory);
        function copyTree(source, destination) {
            const stat = fs.lstatSync(source);
            if (stat.isSymbolicLink())
                throw new Error(`Refusing release symlink: ${source}`);
            if (stat.isDirectory()) {
                fs.mkdirSync(destination, { recursive: true });
                for (const item of fs.readdirSync(source))
                    copyTree(
                        path.join(source, item),
                        path.join(destination, item),
                    );
            } else fs.copyFileSync(source, destination);
        }
        const removeReleaseChild = (target) => {
            const absolute = path.resolve(target);
            if (!absolute.startsWith(releaseRoot + path.sep))
                throw new Error('Unsafe release cleanup path.');
            fs.rmSync(absolute, { recursive: true, force: true });
        };
        function syncTree(source, target) {
            const sourceStat = fs.lstatSync(source);
            const targetStat = fs.existsSync(target)
                ? fs.lstatSync(target)
                : undefined;
            if (sourceStat.isSymbolicLink() || targetStat?.isSymbolicLink())
                throw new Error('Release files cannot be links.');
            if (sourceStat.isDirectory()) {
                if (targetStat && !targetStat.isDirectory())
                    removeReleaseChild(target);
                fs.mkdirSync(target, { recursive: true });
                const names = fs.readdirSync(source);
                for (const name of names)
                    syncTree(path.join(source, name), path.join(target, name));
                for (const name of fs.readdirSync(target)) {
                    if (!names.includes(name))
                        removeReleaseChild(path.join(target, name));
                }
            } else {
                if (targetStat?.isDirectory()) removeReleaseChild(target);
                if (
                    !fs.existsSync(target) ||
                    !fs.readFileSync(source).equals(fs.readFileSync(target))
                )
                    fs.copyFileSync(source, target);
            }
        }
        copyTree(vsix, path.join(directory, 'excph-vscode.vsix'));
        copyTree(
            browserArchive,
            path.join(directory, 'excph-browser-backend.zip'),
        );
        copyTree(
            path.join(root, 'packages/chrome/chrome/unpacked'),
            path.join(directory, 'chrome-unpacked'),
        );
        for (const platform of ['windows', 'macos']) {
            for (const file of fs.readdirSync(
                path.join(root, 'installer', platform),
            ))
                copyTree(
                    path.join(root, 'installer', platform, file),
                    path.join(directory, file),
                );
        }
        copyTree(
            path.join(root, 'packages/protocol/LICENSE'),
            path.join(directory, 'LICENSE-PROTOCOL-MIT.txt'),
        );
        copyTree(path.join(root, 'packages/chrome/LICENSE'), path.join(directory, 'LICENSE-CHROME-MIT.txt'));
        copyTree(path.join(root, 'packages/chrome/third-party'), path.join(directory, 'browser-third-party'));
        copyTree(path.join(root, 'packages/vscode/native/third-party'), path.join(directory, 'native-third-party'));
        for (const file of ['frontend-THIRD-PARTY-NOTICES.txt', 'backend-THIRD-PARTY-NOTICES.txt'])
            copyTree(path.join(root, 'packages/vscode/dist', file), path.join(directory, `VSCODE-${file}`));
        copyTree(path.join(root, 'packages/chrome/dist/THIRD-PARTY-NOTICES.txt'), path.join(directory, 'BROWSER-THIRD-PARTY-NOTICES.txt'));
        copyTree(path.join(root, 'SOURCE.md'), path.join(directory, 'SOURCE.md'));
        for (const file of ['LICENSE', 'LICENSES.md'])
            copyTree(path.join(root, file), path.join(directory, file));
        fs.writeFileSync(path.join(directory, 'excph-source.zip'), createSourceBundle(root));
        copyTree(
            path.join(root, 'packages/vscode/LICENSE'),
            path.join(directory, 'LICENSE-VSCODE-GPL-3.0.txt'),
        );
        copyTree(
            path.join(root, 'packages/vscode/third-party/testlib-LICENSE.txt'),
            path.join(directory, 'LICENSE-TESTLIB-MIT.txt'),
        );
        copyTree(
            path.join(root, 'packages/vscode/third-party/testlib-NOTICE.txt'),
            path.join(directory, 'TESTLIB-NOTICE.txt'),
        );
        copyTree(
            path.join(root, 'UPSTREAM.md'),
            path.join(directory, 'UPSTREAM.md'),
        );
        fs.writeFileSync(
            path.join(directory, marker),
            JSON.stringify({ bundle: name, vscode, browser }, null, 2) + '\n',
        );
        const zip = new AdmZip();
        function addTree(source, relative) {
            for (const file of fs.readdirSync(source)) {
                const absolute = path.join(source, file);
                const entryName = `${relative}/${file}`;
                if (fs.lstatSync(absolute).isDirectory())
                    addTree(absolute, entryName);
                else {
                    const executable = /\.(command|sh)$/.test(file);
                    const entry = zip.addFile(
                        entryName,
                        fs.readFileSync(absolute),
                        '',
                        executable ? 0o755 : 0o644,
                    );
                    entry.header.made = (3 << 8) | 20;
                }
            }
        }
        addTree(directory, name);
        zip.writeZip(stagedZip);
        const check = new AdmZip(stagedZip);
        for (const entry of check.getEntries()) {
            if (entry.isDirectory) continue;
            const bytes = entry.getData();
            if (
                bytes.length !== entry.header.size ||
                crc32(bytes) >>> 0 !== entry.header.crc >>> 0
            )
                throw new Error(
                    `Release ZIP validation failed: ${entry.entryName}`,
                );
        }
        for (const file of ['安装.command', 'install-macos.sh']) {
            const entry = check.getEntry(`${name}/${file}`);
            if (
                !entry ||
                ((entry.attr >>> 16) & 0o111) !== 0o111 ||
                entry.header.made >>> 8 !== 3
            )
                throw new Error('macOS launcher permissions were lost.');
        }
        auditArchive(fs.readFileSync(stagedZip), { label: `${name}.zip`, root });
        const hadDirectory = fs.existsSync(destination);
        let touchedDirectory = false;
        try {
            // Chrome may keep a directory handle open. Keep the loaded path and
            // directory itself in place, backing up files before updating them.
            if (hadDirectory) copyTree(destination, backup);
            if (fs.existsSync(zipPath)) fs.renameSync(zipPath, backupZip);
            touchedDirectory = true;
            syncTree(directory, destination);
            fs.renameSync(stagedZip, zipPath);
        } catch (error) {
            // Retain recoverable backups if restoring the old release itself fails.
            cleanup = false;
            if (touchedDirectory) {
                if (hadDirectory) syncTree(backup, destination);
                else removeReleaseChild(destination);
            }
            if (fs.existsSync(backupZip)) fs.renameSync(backupZip, zipPath);
            cleanup = true;
            throw error;
        }
        return { directory: destination, zipPath };
    } finally {
        if (cleanup) {
            if (
                path.dirname(stage) !== releaseRoot ||
                !path.basename(stage).startsWith('.exCPH-stage-')
            )
                throw new Error('Unsafe release staging path.');
            fs.rmSync(stage, { recursive: true, force: true });
        }
    }
}

module.exports = { createReleaseBundle };
if (require.main === module) {
    const result = createReleaseBundle();
    console.log(
        `Created ${result.zipPath} (${
            fs.statSync(result.zipPath).size
        } bytes).`,
    );
}
