const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { generateNotices, collectBundledFiles, ThirdPartyNoticesPlugin } = require('../generate-third-party-notices.cjs');

const mit = (author) => `MIT License\n\nCopyright (c) ${author}\n\n` +
    'Permission is hereby granted, free of charge, to any person obtaining a copy\n' +
    'of this software and associated documentation files (the "Software"), to deal\n' +
    'in the Software without restriction, including without limitation the rights\n' +
    'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell\n' +
    'copies of the Software, and to permit persons to whom the Software is\n' +
    'furnished to do so, subject to the following conditions:\n\n' +
    'The above copyright notice and this permission notice shall be included in all\n' +
    'copies or substantial portions of the Software.\n\n' +
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.\n';

function fixture(t) {
    const temporary = fs.realpathSync(os.tmpdir());
    const root = fs.mkdtempSync(path.join(temporary, 'excph-license-test-'));
    t.after(() => {
        assert.equal(path.dirname(path.resolve(root)), temporary);
        assert.ok(path.basename(root).startsWith('excph-license-test-'));
        fs.rmSync(root, { recursive: true, force: true });
    });
    const write = (file, content) => {
        const target = path.join(root, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
        return target;
    };
    const addPackage = (directory, name, version = '1.0.0', extra = {}) => {
        write(`${directory}/package.json`, JSON.stringify({ name, version, license: 'MIT', ...extra }));
        write(`${directory}/LICENSE`, mit(name));
        return write(`${directory}/index.js`, 'module.exports = {};');
    };
    addPackage('packages/protocol', '@cph/protocol', '0.1.0');
    addPackage('packages/vscode', 'exCPH');
    return { root, write, addPackage, packageDirectory: path.join(root, 'packages/vscode') };
}

test('actual bundled modules include nested package versions and skip unused dependencies and types', (t) => {
    const fixtureData = fixture(t);
    const { root, addPackage, write } = fixtureData;
    const first = addPackage('packages/vscode/node_modules/library', 'library', '1.0.0', {
        dependencies: { 'not-bundled': '*' },
        repository: { url: 'git+https://github.com/example/library.git' },
    });
    const nested = addPackage('packages/vscode/node_modules/library/node_modules/library', 'library', '2.0.0');
    const type = addPackage('packages/vscode/node_modules/@types/library', '@types/library');
    write('packages/vscode/node_modules/not-bundled/package.json', JSON.stringify({ name: 'not-bundled' }));
    write('packages/vscode/node_modules/library/lib/package.json', JSON.stringify({ type: 'module' }));
    const submodule = write('packages/vscode/node_modules/library/lib/submodule.js', 'export {};');
    const text = generateNotices({ ...fixtureData, bundledFiles: [first, nested, type, submodule, `${first}?loader=1`] });
    assert.match(text, /library 1\.0\.0/);
    assert.match(text, /library 2\.0\.0/);
    assert.match(text, /@cph\/protocol 0\.1\.0/);
    assert.match(text, /来源：https:\/\/github\.com\/example\/library\.git/);
    assert.equal(text.split('library 1.0.0').length - 1, 1);
    assert.doesNotMatch(text, /not-bundled|@types\/library/);
    assert.ok(!text.includes(root), 'notices must not expose local build paths');
});

test('dependency-list mode follows runtime dependencies without development or optional tools', (t) => {
    const data = fixture(t);
    data.addPackage('packages/vscode', 'exCPH', '1.0.0', {
        dependencies: { library: '*', '@types/library': '*' },
        devDependencies: { compiler: '*' },
        optionalDependencies: { 'unused-native': '*' },
    });
    data.addPackage('packages/vscode/node_modules/library', 'library', '1.0.0', { dependencies: { transitive: '*' } });
    data.addPackage('packages/vscode/node_modules/library/node_modules/transitive', 'transitive');
    const text = generateNotices(data);
    assert.match(text, /library 1\.0\.0/);
    assert.match(text, /transitive 1\.0\.0/);
    assert.doesNotMatch(text, /compiler|unused-native|@types\/library/);
});

test('asset-only codicons retains both licenses, attribution and an upstream NOTICE', (t) => {
    const data = fixture(t);
    const directory = 'packages/vscode/node_modules/@vscode/codicons';
    data.write(`${directory}/package.json`, JSON.stringify({
        name: '@vscode/codicons', version: '0.0.35', license: 'CC-BY-4.0', author: { name: 'Microsoft Corporation' },
        repository: 'git+https://github.com/microsoft/vscode-codicons.git',
    }));
    data.write(`${directory}/LICENSE`, 'Creative Commons Attribution 4.0 International Public License\n');
    data.write(`${directory}/LICENSE-CODE`, mit('Microsoft Corporation'));
    data.write(`${directory}/NOTICE`, 'Upstream attribution must be retained.\n');
    const text = generateNotices({ ...data, bundledFiles: [], extraPackages: ['@vscode/codicons'] });
    assert.match(text, /CC-BY-4\.0（图标内容）；MIT（代码）/);
    assert.match(text, /作者：Microsoft Corporation/);
    assert.match(text, /--- LICENSE-CODE ---/);
    assert.match(text, /Creative Commons Attribution/);
    assert.match(text, /Upstream attribution must be retained/);
    fs.unlinkSync(path.join(data.root, directory, 'LICENSE-CODE'));
    assert.throws(() => generateNotices({ ...data, bundledFiles: [], extraPackages: ['@vscode/codicons'] }), /both LICENSE and LICENSE-CODE/);
});

test('python-shell extracts its complete license section without unrelated README content', (t) => {
    const data = fixture(t);
    const file = data.addPackage('packages/vscode/node_modules/python-shell', 'python-shell', '5.0.0');
    fs.unlinkSync(path.join(path.dirname(file), 'LICENSE'));
    const original = mit('2014 Nicolas Mercier');
    data.write('packages/vscode/node_modules/python-shell/README.md',
        '# python-shell\n\nUsage instructions\n\n## License\n\n' + original + '\n## Contributing\nUnrelated instructions\n');
    const text = generateNotices({ ...data, bundledFiles: [file] });
    assert.ok(text.includes(original));
    assert.doesNotMatch(text, /Usage instructions|Unrelated instructions/);
});

test('a missing or empty license fails instead of silently omitting a bundled package', (t) => {
    const data = fixture(t);
    const file = data.addPackage('packages/vscode/node_modules/library', 'library');
    fs.unlinkSync(path.join(path.dirname(file), 'LICENSE'));
    data.write('packages/vscode/node_modules/library/NOTICE', 'A notice without a license.');
    assert.throws(() => generateNotices({ ...data, bundledFiles: [file] }), /Missing complete license for library@1\.0\.0/);
    data.write('packages/vscode/node_modules/library/LICENSE', '  \n');
    assert.throws(() => generateNotices({ ...data, bundledFiles: [file] }), /Missing complete license|Empty license/);
});

test('supplemental license files are local, explicit and restricted to the reviewed version', (t) => {
    const data = fixture(t);
    const directory = 'packages/vscode/node_modules/use-composed-ref';
    const file = data.addPackage(directory, 'use-composed-ref', '1.4.0');
    fs.unlinkSync(path.join(path.dirname(file), 'LICENSE'));
    data.write('third-party/use-composed-ref-LICENSE.txt', mit('Andarist'));
    data.write('third-party/use-composed-ref-NOTICE.txt', 'Upstream declares MIT without a separate license file.\n');
    const supplementalLicenseFiles = {
        'use-composed-ref@1.4.0': {
            licenseFile: 'third-party/use-composed-ref-LICENSE.txt',
            noticeFile: 'third-party/use-composed-ref-NOTICE.txt',
        },
    };
    const text = generateNotices({ ...data, bundledFiles: [file], supplementalLicenseFiles });
    assert.match(text, /Copyright \(c\) Andarist/);
    assert.match(text, /Upstream declares MIT/);
    data.write(`${directory}/package.json`, JSON.stringify({ name: 'use-composed-ref', version: '1.5.0', license: 'MIT' }));
    assert.throws(() => generateNotices({ ...data, bundledFiles: [file], supplementalLicenseFiles }), /Missing complete license for use-composed-ref@1\.5\.0/);
    assert.throws(() => generateNotices({ ...data, bundledFiles: [], supplementalLicenses: {
        'use-composed-ref': { text: mit('Andarist') },
    } }), /exact package@version/);
});

test('webpack collection follows concatenated modules and excludes modules absent from output chunks', (t) => {
    const data = fixture(t);
    const file = data.addPackage('packages/vscode/node_modules/library', 'library');
    const child = { resource: `${file}?ignored-query` };
    const included = { modules: [child], rootModule: child };
    const omitted = { resource: path.join(data.root, 'node_modules/not-emitted/index.js') };
    const compilation = {
        modules: new Set([included, omitted]),
        chunkGraph: { getNumberOfModuleChunks: (module) => module === included ? 1 : 0 },
    };
    assert.deepEqual(collectBundledFiles(compilation), [file]);
});

test('webpack plugin emits notices from actual modules and reports missing-license failures', (t) => {
    const data = fixture(t);
    const file = data.addPackage('packages/vscode/node_modules/library', 'library');
    let emit;
    const plugin = new ThirdPartyNoticesPlugin({ ...data, filename: 'backend-THIRD-PARTY-NOTICES.txt' });
    plugin.apply({ hooks: { afterEmit: { tap: (_name, callback) => { emit = callback; } } } });
    const compilation = {
        modules: new Set([{ resource: file }]),
        outputOptions: { path: path.join(data.root, 'packages/vscode/dist') },
        errors: [],
    };
    emit(compilation);
    const target = path.join(compilation.outputOptions.path, 'backend-THIRD-PARTY-NOTICES.txt');
    assert.match(fs.readFileSync(target, 'utf8'), /library 1\.0\.0/);
    fs.unlinkSync(path.join(path.dirname(file), 'LICENSE'));
    assert.throws(() => emit(compilation), /Missing complete license/);
});
