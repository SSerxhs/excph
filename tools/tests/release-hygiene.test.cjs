const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const os = require('node:os');
const AdmZip = require(require.resolve('adm-zip', { paths: [path.resolve(__dirname, '../../packages/vscode')] }));
const { auditArchive } = require('../release-hygiene.cjs');
const zip = files => {
    const archive = new AdmZip();
    for (const [file, data] of Object.entries(files)) archive.addFile(file, Buffer.from(data));
    return archive.toBuffer();
};
// Write hostile names into the ZIP headers so the library's creation-time
// normalization cannot turn a traversal regression fixture into a safe file.
const rawNameZip = file => {
    const target = Buffer.from(file);
    const original = Buffer.alloc(target.length, 0x78);
    const bytes = zip({ [original.toString()]: 'fixture' });
    for (let offset = 0; (offset = bytes.indexOf(original, offset)) !== -1; offset += original.length) target.copy(bytes, offset);
    return bytes;
};

test('nested production packages reject source maps, account paths and private files', () => {
    for (const files of [
        { 'dist/app.js': '//# sourceMappingURL=data:application/json;base64,e30=' },
        { 'dist/app.js': 'const folder="D:\\\\project\\\\private-build";' },
        { 'dist/app.js': 'const folder="/Users/build-person/project";' },
        { '.env': 'fixture' },
        { 'old.log': 'fixture' },
        { 'server/server.js': 'fixture' },
    ]) assert.throws(() => auditArchive(zip({ 'extension.vsix': zip(files) })), /Unexpected|Build account/);
    assert.equal(auditArchive(zip({ 'LICENSE.txt': 'Copyright SSerxhs', 'dist/app.js': 'console.error("操作失败");' })), 2);
});

test('source archives permit test source but reject generated test output', () => {
    assert.equal(auditArchive(zip({ 'src/tests/parser.test.ts': '// fixture' }), { sourceOnly: true }), 1);
    assert.throws(() => auditArchive(zip({ 'test-dist/tests/parser.js': '// fixture' }), { sourceOnly: true }), /development/);
});

test('source contents and nested source archives cannot bypass credential checks', () => {
    const token = ['ghp_', 'a'.repeat(36)].join('');
    for (const sourceOnly of [false, true]) {
        assert.throws(() => auditArchive(zip({ 'src/tests/fixture.ts': token }), { sourceOnly }), /private credential/);
        assert.throws(() => auditArchive(zip({ 'excph-source.zip': zip({ 'src/main.ts': token }) }), { sourceOnly }), /private credential/);
        assert.throws(() => auditArchive(zip({ 'payload.zip': zip({ 'src/main.ts': token }) }), { sourceOnly }), /private credential/);
    }
});

test('UTF-8 and both UTF-16 byte orders are scanned, including unaligned binary strings', () => {
    const token = ['github_pat_', 'a'.repeat(48)].join('');
    const utf16 = Buffer.from(token, 'utf16le');
    const samples = [Buffer.from(token), utf16, Buffer.from(utf16).swap16(), Buffer.concat([Buffer.from([0xff]), utf16])];
    for (const data of samples) {
        assert.throws(() => auditArchive(zip({ 'src/main.ts': data }), { sourceOnly: true }), /private credential/);
    }
    const privatePath = path.join(os.homedir(), 'sensitive-place', 'settings.json');
    assert.throws(() => auditArchive(zip({ 'asset.dat': Buffer.from(privatePath, 'utf16le') })), /Build account/);
});

test('vendor credentials and long literal or registry credentials are rejected without printing values', () => {
    const samples = [
        ['ASIA', 'A'.repeat(16)].join(''),
        ['AIza', 'a'.repeat(35)].join(''),
        ['xoxb-', 'a'.repeat(30)].join(''),
        ['sk_live_', 'a'.repeat(30)].join(''),
        ['sk-proj-', 'a'.repeat(40)].join(''),
        ['npm_', 'a'.repeat(36)].join(''),
        ['hf_', 'a'.repeat(36)].join(''),
        ['-----BEGIN ', 'ENCRYPTED PRIVATE KEY-----'].join(''),
        ['eyJ', 'a'.repeat(12), '.', 'b'.repeat(16), '.', 'c'.repeat(16)].join(''),
        JSON.stringify({ token: 'b'.repeat(28) }),
        JSON.stringify({ client_secret: 'b'.repeat(28) }),
        '//registry.npmjs.org/:_authToken=' + 'b'.repeat(28),
        'AWS_SECRET_ACCESS_KEY=' + 'b'.repeat(40),
        'https://example:' + 'password@example.com/',
        'Authorization: Bearer ' + 'b'.repeat(32),
    ];
    for (const value of samples) {
        assert.throws(() => auditArchive(zip({ 'src/config.ts': value }), { sourceOnly: true }), error => {
            assert.match(error.message, /private credential/);
            assert.ok(!error.message.includes(value));
            return true;
        });
    }
    assert.equal(auditArchive(zip({ '.npmrc': '//registry.npmjs.org/:_authToken=${NPM_TOKEN}', 'src/test.ts': 'const token = "__FIXTURE_TOKEN__";' }), { sourceOnly: true }), 2);
});

test('empty cookie lookup names do not become credentials or hide adjacent credential assignments', () => {
    for (const quote of ['"', "'"]) {
        const lookup = `const n=document.cookie.split(";").map(x=>x.trim()).find(x=>x.startsWith(${quote}XSRF-TOKEN=${quote}));const t=n?.slice(11);if(t){headers.set("x-xsrf-token",t)}`;
        for (const sourceOnly of [false, true]) {
            assert.equal(auditArchive(zip({ 'src/app.js': lookup }), { sourceOnly }), 1);
            const literal = JSON.stringify('b'.repeat(28));
            for (const contents of [lookup + `;const token=${literal};`, `const password=${literal};` + lookup, lookup + ';' + JSON.stringify({ 'XSRF-TOKEN': 'b'.repeat(28) })]) {
                assert.throws(() => auditArchive(zip({ 'src/app.js': contents }), { sourceOnly }), /private credential/);
            }
        }
    }
});

test('only explicit source fixtures can contain synthetic paths; actual home and workspace stay private', () => {
    const synthetic = '/Users/fixture/main.cpp';
    assert.equal(auditArchive(zip({ 'src/tests/parser.test.ts': synthetic }), { sourceOnly: true }), 1);
    assert.throws(() => auditArchive(zip({ 'src/parser.ts': synthetic }), { sourceOnly: true }), /local path/);
    assert.throws(() => auditArchive(zip({ 'src/tests/parser.test.ts': synthetic })), /local path/);
    for (const privatePath of [path.join(os.homedir(), 'private', 'main.cpp'), path.join(__dirname, 'private', 'main.cpp')]) {
        assert.throws(() => auditArchive(zip({ 'src/tests/parser.test.ts': privatePath }), { sourceOnly: true }), /Build account/);
        assert.throws(() => auditArchive(zip({ 'src/tests/parser.test.ts': privatePath.replace(/\\/g, '\\\\') }), { sourceOnly: true }), /Build account/);
    }
    assert.throws(() => auditArchive(zip({ 'src/tests/parser.test.ts': synthetic }), { sourceOnly: true, root: '/Users/fixture' }), /Build account/);
    const otherAccount = ['C:', 'Users', 'real-person', 'main.cpp'].join('/');
    assert.throws(() => auditArchive(zip({ 'src/tests/parser.test.ts': otherAccount }), { sourceOnly: true }), /local path/);
    for (const account of ['fixture person', 'ExampleUser Smith', 'fixture\tperson', 'example-user.extra']) {
        for (const prefix of [['', 'Users'], ['C:', 'Users']]) {
            const privatePath = [...prefix, account, 'main.cpp'].join('/');
            assert.throws(() => auditArchive(zip({ 'src/tests/parser.test.ts': privatePath }), { sourceOnly: true }), /local path/);
        }
    }
    assert.equal(auditArchive(zip({ 'pdf.js': 'var virtualHome = "/home/web_user";' })), 1);
});

test('source archives reject private caches and unexpected binaries', () => {
    for (const file of ['data.prob', 'data.tcs', 'state.db', 'state.sqlite3', 'source.bak', 'source.orig', '.edit.swp', 'identity.pfx', 'identity.p12', 'passwords.kdbx', 'Cookies', 'Login Data', 'Local State', 'helper.exe', 'code.obj', 'code.o', 'dump.bin', '.cph-run-session/result.json', '.idea/config.xml', '.DS_Store', 'Thumbs.db']) {
        assert.throws(() => auditArchive(zip({ [`exCPH-source/tools/${file}`]: 'fixture' }), { sourceOnly: true }), /development\/private/);
    }
    assert.equal(auditArchive(zip({ 'exCPH-source/packages/vscode/native/win32-x64/memory-runner.exe': Buffer.from([0x4d, 0x5a]) }), { sourceOnly: true }), 1);
});

test('testcase metadata and whole cache directories are rejected in every package and nested bundle', () => {
    const cacheFiles = [
        'custom-save/problem.prob',
        'custom-save/problem.PROB',
        'custom-save/.problem.cpp_hash.prob.0123456789abcdef.tmp',
        'custom-save/problem.PROB.ABCDEF0123456789.TMP',
        'packages/protocol/nested/problem.pRoB.multi.part.tMp',
        'custom-save/problem.prob.data/7.in',
        'custom-save/problem.prob.data/deep/arbitrary.txt',
        'packages/protocol/nested/orphan.PROB.DATA/notes.md',
        'orphan.prob.data/',
    ];
    const wrappers = [
        bytes => bytes,
        bytes => zip({ 'excph-source.zip': bytes }),
        bytes => zip({ 'extension.vsix': bytes }),
        bytes => zip({ 'browser-chrome.zip': bytes }),
        bytes => zip({ 'exCPH.zip': zip({ 'extension.vsix': bytes }) }),
        bytes => zip({ 'exCPH.zip': zip({ 'browser-chrome.zip': bytes }) }),
        bytes => zip({ 'exCPH.zip': zip({ 'excph-source.zip': bytes }) }),
    ];
    for (const sourceOnly of [false, true]) {
        for (const file of cacheFiles) {
            for (const wrap of wrappers) {
                assert.throws(() => auditArchive(wrap(zip({ [file]: 'private testcase' })), { sourceOnly }), /development\/private/, file);
            }
        }
        const nearbyNames = {
            'custom-save/problem.prob.data-not-cache/notes.md': 'fixture',
            'custom-save/problem.prob.data.txt': 'fixture',
            'custom-save/problem.probability/notes.md': 'fixture',
            'custom-save/ordinary.0123456789abcdef.tmp': 'fixture',
            'custom-save/problem.prob.tmp': 'fixture',
            'custom-save/problem.prob.0123456789abcdef.tmp.txt': 'fixture',
        };
        assert.equal(auditArchive(zip(nearbyNames), { sourceOnly }), 6);
    }
});

test('unsafe archive names are rejected before reading or skipping entries', () => {
    for (const file of ['../private.json', 'src/../private.json', 'src\\..\\private.json', '/absolute.json', 'C:/absolute.json', 'C:relative.json', 'src/./file.ts', 'src//file.ts', 'file.ts:stream', 'src/file.ts.', 'src/CON.txt']) {
        assert.throws(() => auditArchive(rawNameZip(file)), /Unsafe archive member/);
    }
});

test('duplicate ZIP members and Windows case collisions cannot overwrite source', () => {
    assert.throws(() => auditArchive(zip({ 'src/A.ts': 'first', 'src/a.ts': 'second' })), /Duplicate archive member/);
    const bytes = zip({ 'src/a.ts': 'first', 'src/b.ts': 'second' });
    const from = Buffer.from('src/b.ts');
    const to = Buffer.from('src/a.ts');
    for (let offset = 0; (offset = bytes.indexOf(from, offset)) !== -1; offset += from.length) to.copy(bytes, offset);
    assert.throws(() => auditArchive(bytes), /Duplicate (?:archive member|entry name)/);
});

test('archive symlinks and excessive recursive nesting are rejected', () => {
    const archive = new AdmZip();
    archive.addFile('link', Buffer.from('target'), '', 0o120777);
    archive.getEntries()[0].header.attr = (0o120777 << 16) >>> 0;
    assert.throws(() => auditArchive(archive.toBuffer()), /cannot contain links/);
    let bytes = zip({ 'safe.txt': 'fixture' });
    for (let index = 0; index < 10; index++) bytes = zip({ 'nested.zip': bytes });
    assert.throws(() => auditArchive(bytes), /nesting limit/);
});

test('oversized ZIP metadata is rejected before attempting decompression', () => {
    const bytes = zip({ 'safe.txt': 'fixture' });
    const centralHeader = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    assert.ok(centralHeader >= 0);
    bytes.writeUInt32LE(65 * 1024 * 1024, centralHeader + 24);
    assert.throws(() => auditArchive(bytes), /Archive size limit/);
});
