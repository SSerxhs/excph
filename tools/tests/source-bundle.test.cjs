const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createSourceBundle } = require('../create-source-bundle.cjs');
const { auditArchive } = require('../release-hygiene.cjs');
const AdmZip = require(require.resolve('adm-zip', {
    paths: [path.resolve(__dirname, '../../packages/vscode')],
}));

test('matching workspace source keeps test tools but excludes execution reports and private files', (t) => {
    const parent = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(parent, 'excph-source-test-'));
    t.after(() => {
        assert.equal(path.dirname(root), parent);
        assert.ok(path.basename(root).startsWith('excph-source-test-'));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const files = {
        'package.json': '{"workspaces":["packages/*","tools/live-submit-tests"]}',
        'pnpm-workspace.yaml': 'packages:\n  - packages/*\n  - tools/live-submit-tests\n',
        'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
        'packages/vscode/package.json': '{"version":"0.1.0"}',
        'packages/chrome/package.json': '{"version":"0.1.0"}',
        'packages/protocol/src/index.ts': 'export const version = 1;',
        'tools/live-submit-tests/package.json': '{"name":"@cph/live-submit-tests"}',
        'tools/live-submit-tests/src/runner.ts': 'export const fixture = true;',
        'LICENSE': 'GPL-3.0-or-later fixture license',
        'LICENSES.md': 'Component license scope fixture',
        '.gitattributes': 'installer/macos/*.sh text eol=lf\n',
        'tools/ordinary.tmp': 'non-problem temporary fixture',
        'packages/vscode/custom-save/answer.prob': '{"input":"private testcase"}',
        'packages/vscode/custom-save/.answer.cpp_hash.prob.0123456789abcdef.tmp': '{"input":"private inline testcase"}',
        'tools/save-location/answer.PROB.ABCDEF0123456789.TMP': '{"output":"private inline testcase"}',
        'docs/save-location/answer.pRoB.multi.part.tMp': 'private temporary metadata',
        'packages/vscode/custom-save/answer.prob.data/7.in': 'private input',
        'packages/vscode/custom-save/answer.prob.data/7.out': 'private output',
        'packages/chrome/orphan.prob.data/arbitrary.txt': 'orphan testcase data',
        'packages/protocol/nested/custom-save/orphan.PROB.DATA/state.db': 'orphan private cache',
        'tools/custom-save/problem.PROB': '{"output":"private testcase"}',
        'tools/custom-save/problem.PROB.DATA/deep/identity.p12': 'cache contents must not be visited',
        'docs/save-location/orphan.prob.data/notes.md': 'private cache notes',
        'tools/live-submit-tests/reports/result.json': '{"runtime":"private"}',
        'tools/live-submit-tests/.runs/session.json': '{"runtime":"private"}',
        'tools/live-submit-tests/reports/.runs/session.json': '{"runtime":"private"}',
        'tools/live-submit-tests/.env': 'PRIVATE=value',
        'tools/live-submit-tests/browser-authorization.json': '{}',
        'tools/live-submit-tests/coverage/result.json': '{}',
        'tools/__pycache__/script.pyc': 'compiled',
        'tools/.cph-run-fixture/output.txt': 'private execution output',
        'tools/.idea/workspace.xml': 'private IDE state',
        'packages/vscode/.DS_Store': 'Finder metadata',
        'packages/vscode/Thumbs.db': 'thumbnail metadata',
        'packages/vscode/docs/img/checker.png': 'obsolete screenshot',
        'packages/vscode/screenshots/screenshot-main.png': 'obsolete screenshot',
        'packages/vscode/src/webview/frontend/CatCompanion.tsx': 'obsolete component',
        'packages/vscode/src/webview/frontend/meow.mp3': 'obsolete audio',
        'docs/macos-validation.md': 'obsolete validation report',
        'docs/macos-validation-2026-10-29.md': 'obsolete validation report',
        'docs/in-app-browser-crawl-audit.md': 'obsolete validation report',
        'docs/multi-oj-crawl-audit.md': 'obsolete validation report',
        'docs/automatic-checker-verification.md': 'obsolete validation report',
        'packages/vscode/.github/workflows/old.yml': 'obsolete upstream workflow',
        'packages/vscode/.agent/old.md': 'obsolete upstream agent configuration',
        'packages/vscode/.vscode/settings.json': 'private IDE configuration',
    };
    for (const [file, data] of Object.entries(files)) {
        const target = path.join(root, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, data);
    }
    const archive = new AdmZip(createSourceBundle(root));
    const names = archive.getEntries().map((entry) => entry.entryName);
    for (const file of Object.keys(files).slice(0, 12)) {
        assert.ok(names.includes(`exCPH-source/${file}`), file);
        assert.equal(archive.readAsText(`exCPH-source/${file}`), files[file]);
    }
    for (const file of Object.keys(files).slice(12)) {
        assert.ok(!names.includes(`exCPH-source/${file}`), file);
    }
    const manifest = JSON.parse(archive.readAsText('exCPH-source/SOURCE-MANIFEST.json'));
    assert.equal(manifest.vscode, '0.1.0');
    assert.equal(manifest.browser, '0.1.0');
    assert.deepEqual(Object.keys(manifest.files).sort(), Object.keys(files).slice(0, 12).sort());
});

test('source archive audit rejects injected execution records', () => {
    for (const directory of ['reports', '.runs', 'coverage', '__pycache__']) {
        const archive = new AdmZip();
        archive.addFile(`exCPH-source/tools/live-submit-tests/${directory}/result.json`, Buffer.from('{}'));
        assert.throws(() => auditArchive(archive.toBuffer(), { sourceOnly: true }), /Unexpected development\/private file/);
    }
});

test('source archive audit rejects obsolete upstream media, reports and configuration', () => {
    const files = [
        'packages/vscode/docs/img/checker.png',
        'packages/vscode/screenshots/screenshot-main.png',
        'packages/vscode/src/webview/frontend/CatCompanion.tsx',
        'packages/vscode/src/webview/frontend/meow.mp3',
        'docs/macos-validation.md',
        'docs/macos-validation-2026-10-29.md',
        'docs/in-app-browser-crawl-audit.md',
        'docs/multi-oj-crawl-audit.md',
        'docs/automatic-checker-verification.md',
        'packages/vscode/.github/workflows/old.yml',
        'packages/vscode/.agent/old.md',
        'packages/vscode/.vscode/settings.json',
    ];
    for (const file of files) {
        for (const prefix of ['', 'exCPH-source/']) {
            const archive = new AdmZip();
            archive.addFile(`${prefix}${file}`, Buffer.from('fixture'));
            assert.throws(() => auditArchive(archive.toBuffer(), { sourceOnly: true }), /Unexpected development\/private file/);
        }
    }
});

test('source collection fails on unexpected private files and audits registry credentials', (t) => {
    const parent = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(parent, 'excph-source-private-test-'));
    t.after(() => {
        assert.equal(path.dirname(root), parent);
        assert.ok(path.basename(root).startsWith('excph-source-private-test-'));
        fs.rmSync(root, { recursive: true, force: true });
    });
    for (const directory of ['packages/vscode', 'packages/chrome', 'tools']) fs.mkdirSync(path.join(root, directory), { recursive: true });
    for (const packageName of ['vscode', 'chrome']) fs.writeFileSync(path.join(root, 'packages', packageName, 'package.json'), '{"version":"0.1.0"}');
    for (const file of ['data.tcs', 'state.sqlite3', 'identity.p12', 'helper.exe', 'code.obj', 'source.orig']) {
        const target = path.join(root, 'tools', file);
        fs.writeFileSync(target, 'fixture');
        assert.throws(() => createSourceBundle(root), /Unexpected private\/generated source file/);
        fs.unlinkSync(target);
    }
    const npmrc = path.join(root, '.npmrc');
    fs.writeFileSync(npmrc, '//registry.npmjs.org/:_authToken=' + 'a'.repeat(28));
    assert.throws(() => createSourceBundle(root), /private credential/);
    fs.writeFileSync(npmrc, '//registry.npmjs.org/:_authToken=${NPM_TOKEN}');
    assert.ok(new AdmZip(createSourceBundle(root)).getEntry('exCPH-source/.npmrc'));
    const sourceFile = path.join(root, 'tools', 'build.cjs');
    fs.writeFileSync(sourceFile, `const folder = ${JSON.stringify(root)};`);
    assert.throws(() => createSourceBundle(root), /Build account\/workspace/);
    fs.writeFileSync(sourceFile, JSON.stringify({ token: 'b'.repeat(28) }));
    assert.throws(() => createSourceBundle(root), /private credential/);
});
