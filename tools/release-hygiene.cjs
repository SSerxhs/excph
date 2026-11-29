const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const AdmZip = require(require.resolve('adm-zip', { paths: [path.resolve(__dirname, '../packages/vscode')] }));

const forbiddenFile = /(?:^|\/)(?:[^/]*\.prob\.[^/]*\.tmp|[^/]*\.(?:log|map|pdb|dmp|pem|key|pfx|p12|jks|keystore|kdbx|prob|tcs|db|sqlite\d*|bak|orig|swp|swo|pyc|pyo)|\.env(?:\.[^/]*)?|\.DS_Store|Thumbs\.db|Cookies|Login Data|Local State|Secure Preferences|id_(?:rsa|dsa|ecdsa|ed25519)|window-broker\.secret|browser-authorization\.json|generated\.json)$/i;
const privateDirectory = /(?:^|\/)(?:[^/]*\.prob\.data|\.cph(?:-run-[^/]*)?|\.excph|\.ssh|\.aws|\.reference-cchv2|server)(?:\/|$)/i;
const sourceDevelopmentDirectory = /(?:^|\/)(?:out|test-dist|dist|node_modules|firefox|\.git|\.github|\.vscode|\.agent|\.idea|reports|\.runs|coverage|__pycache__)(?:\/|$)/i;
const excludedSourcePath = /^(?:exCPH-source\/)?(?:packages\/vscode\/(?:docs\/img|screenshots)(?:\/|$)|packages\/vscode\/src\/webview\/frontend\/(?:CatCompanion\.tsx|meow\.mp3)$|docs\/(?:macos-validation(?:-2026-10-29)?|in-app-browser-crawl-audit|multi-oj-crawl-audit|automatic-checker-verification)\.md$)/i;
const sourceBinary = /\.(?:exe|dll|obj|o|bin)$/i;
const nativeRunner = /^(?:exCPH-source\/)?packages\/vscode\/native\/win32-x64\/(?:memory-runner|testlib-checker)\.exe$/;
const staleLog = /Restored to state:|No id in problem tests|Got from webview|View got message|Running custom checker:|exCPH window broker ready:/;
const sourceArchive = /(?:source-code|excph-source)\.zip$/i;
const fixtureFile = /(?:^|\/)(?:tests?|__tests__|fixtures)(?:\/|$)|(?:^|\/)[^/]+\.test\.[^/]+$/i;
// Only visibly synthetic accounts in regression fixtures get an exemption.
// Actual workspace/home prefixes are checked first, including in test files.
const fixtureAccount = /^(?:fixture|exampleuser|example-user|test-user|build-person)$/i;
const strongCredential = /-----BEGIN (?:(?:RSA|EC|OPENSSH|DSA|ENCRYPTED) )?PRIVATE KEY-----|-----BEGIN (?:PGP )PRIVATE KEY BLOCK-----|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{35}|xox[baprs]-[A-Za-z0-9-]{20,}|xapp-\d-[A-Za-z0-9-]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}|sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{30,}|npm_[A-Za-z0-9]{30,}|hf_[A-Za-z0-9]{30,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/;
const credentialField = /\b(?:password|passwd|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|csrf[_-]?token|secret|token|_authToken|_password|AWS_SECRET_ACCESS_KEY)["']?\s*[:=]\s*(["'])([^\r\n"']{6,})\1/gi;
const unquotedCredential = /\b(?:_authToken|_password|AWS_SECRET_ACCESS_KEY|AZURE_STORAGE_KEY|NPM_TOKEN|GITHUB_TOKEN)\s*=\s*([A-Za-z0-9_./~+%=-]{16,})/gi;
const placeholder = /^(?:<[^>]+>|\$\{[^}]+\}|__[A-Z0-9_]+__)$|(?:^|[-_ ])(?:fixture|synthetic|placeholder|example|dummy|redacted)(?:$|[-_ ])|^(?:your[-_ ]|test[-_ ])/i;

const normalizeSlashes = text => text.replace(/\\+/g, '/');
const textViews = data => {
    const views = [data.toString('utf8')];
    // PE resources and UTF-16 strings need not have a BOM or start at offset 0.
    for (const offset of [0, 1]) {
        const length = data.length - offset - ((data.length - offset) % 2);
        if (length <= 0) continue;
        const pairs = data.subarray(offset, offset + length);
        views.push(pairs.toString('utf16le'));
        views.push(Buffer.from(pairs).swap16().toString('utf16le'));
    }
    return views;
};

const auditText = (data, { file, location, root, sourceOnly }) => {
    const fixture = sourceOnly && fixtureFile.test(file);
    const privatePrefixes = [root, os.homedir()].map(prefix => normalizeSlashes(prefix).replace(/\/+$/, '').toLowerCase()).filter(prefix => prefix.length > 1);
    for (const text of textViews(data)) {
        if (!sourceOnly && (/sourceMappingURL\s*=|webpack:\/\//.test(text) || staleLog.test(text)))
            throw new Error(`Unexpected production debug content: ${location}`);
        const normalized = normalizeSlashes(text);
        const lower = normalized.toLowerCase();
        if (privatePrefixes.some(prefix => lower.includes(prefix)))
            throw new Error(`Build account/workspace path in release: ${location}`);
        const localPaths = /(?:[a-z]:\/+((?:Users|Documents and Settings|project|projects|workspace|workspaces|dev))\/([^/"'`\r\n]+)|\/(Users|home)\/([^/"'`\r\n]+))/giu;
        for (const match of normalized.matchAll(localPaths)) {
            const category = (match[1] || match[3]).toLowerCase();
            const account = match[2] || match[4];
            if (category === 'home' && account === 'web_user') continue; // PDF.js/Emscripten virtual home.
            if (fixture && (fixtureAccount.test(account) || (category === 'project' && account === 'private-build'))) continue;
            throw new Error(`Unexpected local path in release: ${location}`);
        }
        if (strongCredential.test(text) || /https?:\/\/[^\s/:]+:[^\s/@]+@/i.test(text) || /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]{24,}=*/i.test(text))
            throw new Error(`Possible private credential in release: ${location}`);
        // This empty cookie-name literal is a lookup key, not an assignment.
        // Mask it before matching so its closing quote cannot consume a later
        // credential assignment in minified JavaScript. All other scans use text.
        const credentialText = text.replace(/(["'])XSRF-TOKEN=\1/g, literal => ' '.repeat(literal.length));
        for (const match of credentialText.matchAll(new RegExp(credentialField.source, credentialField.flags))) {
            const value = match[2];
            if (value.length >= 20 && !placeholder.test(value))
                throw new Error(`Possible private credential in release: ${location}`);
        }
        for (const match of text.matchAll(new RegExp(unquotedCredential.source, unquotedCredential.flags))) {
            if (!placeholder.test(match[1])) throw new Error(`Possible private credential in release: ${location}`);
        }
    }
};

const validateEntryName = (name, location) => {
    const file = name.replace(/\\/g, '/');
    const segments = file.replace(/\/$/, '').split('/');
    if (!file || file.startsWith('/') || /[\x00-\x1f:<>"|?*]/.test(file) || segments.some(segment => !segment || segment === '.' || segment === '..' || /[. ]$/.test(segment) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment)))
        throw new Error(`Unsafe archive member name: ${location}`);
    return file;
};

const auditArchive = (bytes, { sourceOnly = false, label = 'archive', root = path.resolve(__dirname, '..') } = {}) => {
    const budget = { entries: 0, bytes: 0 };
    const visit = (contents, currentLabel, currentSourceOnly, depth) => {
        if (depth > 8) throw new Error(`Archive nesting limit exceeded: ${currentLabel}`);
        const archive = new AdmZip(contents);
        let checked = 0;
        const names = new Set();
        for (const entry of archive.getEntries()) {
            const location = `${currentLabel}!/${entry.entryName}`;
            const file = validateEntryName(entry.entryName, location);
            const identity = file.replace(/\/$/, '').normalize('NFC').toLowerCase();
            if (names.has(identity)) throw new Error(`Duplicate archive member: ${location}`);
            names.add(identity);
            if (++budget.entries > 20000 || entry.header.size > 64 * 1024 * 1024 || (budget.bytes += entry.header.size) > 256 * 1024 * 1024)
                throw new Error(`Archive size limit exceeded: ${location}`);
            if (((entry.header.attr >>> 16) & 0o170000) === 0o120000)
                throw new Error(`Archive cannot contain links: ${location}`);
            if (forbiddenFile.test(file) || privateDirectory.test(file) ||
                (currentSourceOnly && (sourceDevelopmentDirectory.test(file) || excludedSourcePath.test(file) || /(?:^|\/)packages\/chrome\/chrome(?:\/|$)/i.test(file) || (sourceBinary.test(file) && !nativeRunner.test(file)))))
                throw new Error(`Unexpected development/private file: ${location}`);
            if (entry.isDirectory) continue;
            const data = entry.getData();
            if (/\.(?:zip|vsix)$/i.test(file)) {
                checked += visit(data, location, currentSourceOnly || sourceArchive.test(file), depth + 1);
                continue;
            }
            checked++;
            auditText(data, { file, location, root, sourceOnly: currentSourceOnly });
        }
        return checked;
    };
    return visit(bytes, label, sourceOnly, 0);
};

module.exports = { auditArchive, excludedSourcePath };
if (require.main === module) {
    let checked = 0;
    for (const file of process.argv.slice(2)) checked += auditArchive(fs.readFileSync(file), { label: file, sourceOnly: sourceArchive.test(file) });
    console.log(`Release hygiene verified: ${checked} file entries.`);
}
