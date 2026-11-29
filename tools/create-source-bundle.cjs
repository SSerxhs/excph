const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const AdmZip = require(require.resolve('adm-zip', { paths: [path.resolve(__dirname, '../packages/vscode')] }));
const { auditArchive, excludedSourcePath } = require('./release-hygiene.cjs');

const excludedDirectories = new Set(['node_modules', 'out', 'dist', 'test-dist', '.git', '.github', '.cph', '.excph', '.ssh', '.aws', '.reference-cchv2', '.vscode', '.agent', '.idea', 'chrome', 'firefox', 'release', 'server', 'reports', '.runs', 'coverage', '__pycache__']);
const excludedFile = /(?:\.(?:prob|zip|vsix|log|map|pdb|dmp|pem|key|pyc|pyo)$|\.prob\..*\.tmp$|^\.env(?:\.|$)|^\.DS_Store$|^Thumbs\.db$|^generated\.json$|^window-broker\.secret$|^browser-authorization\.json$)/i;
const unexpectedPrivateFile = /(?:\.(?:tcs|db|sqlite\d*|bak|orig|swp|swo|pfx|p12|jks|keystore|kdbx|exe|dll|obj|o|bin)$|^(?:Cookies|Login Data|Local State|Secure Preferences|id_(?:rsa|dsa|ecdsa|ed25519))$)/i;
const nativeRunners = new Set([
    'packages/vscode/native/win32-x64/memory-runner.exe',
    'packages/vscode/native/win32-x64/testlib-checker.exe',
]);

function createSourceBundle(root) {
    root = path.resolve(root);
    const files = [];
    function collect(relative) {
        const file = relative.replace(/\\/g, '/');
        if (excludedSourcePath.test(file)) return;
        const absolute = path.join(root, relative);
        if (!fs.existsSync(absolute)) return;
        const stat = fs.lstatSync(absolute);
        if (stat.isSymbolicLink()) throw new Error(`Source cannot contain links: ${relative}`);
        if (stat.isDirectory()) {
            if (/\.prob\.data$/i.test(path.basename(relative))) return;
            for (const name of fs.readdirSync(absolute).sort()) {
                if (excludedDirectories.has(name) || /^\.cph-run-/i.test(name)) continue;
                collect(path.join(relative, name));
            }
        } else {
            if (!stat.isFile()) throw new Error(`Source must contain regular files: ${file}`);
            if (excludedFile.test(path.basename(relative))) return;
            if (unexpectedPrivateFile.test(path.basename(relative)) && !nativeRunners.has(file))
                throw new Error(`Unexpected private/generated source file: ${file}`);
            files.push(file);
        }
    }
    for (const entry of ['packages/vscode', 'packages/chrome', 'packages/protocol', 'installer', 'tools', 'docs']) collect(entry);
    for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.gitignore', '.gitattributes', 'LICENSE', 'LICENSES.md', 'README.md', 'UPSTREAM.md', 'SOURCE.md', 'AGENTS.md']) collect(file);
    const archive = new AdmZip();
    const manifest = {
        vscode: JSON.parse(fs.readFileSync(path.join(root, 'packages/vscode/package.json'))).version,
        browser: JSON.parse(fs.readFileSync(path.join(root, 'packages/chrome/package.json'))).version,
        files: {},
    };
    for (const relative of files.sort()) {
        const data = fs.readFileSync(path.join(root, relative));
        manifest.files[relative] = crypto.createHash('sha256').update(data).digest('hex');
        archive.addFile(`exCPH-source/${relative}`, data, '', /\.(?:sh|command)$/.test(relative) ? 0o755 : 0o644);
    }
    archive.addFile('exCPH-source/SOURCE-MANIFEST.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
    const bytes = archive.toBuffer();
    auditArchive(bytes, { root, label: 'excph-source.zip', sourceOnly: true });
    return bytes;
}

module.exports = { createSourceBundle };
