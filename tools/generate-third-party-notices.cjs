const fs = require('node:fs');
const path = require('node:path');

const licenseFile = /^(?:licen[cs]e|copying)(?:$|[-_.])/i;
const noticeFile = /^notice(?:$|[-_.])/i;

function readPackage(directory) {
    const resolved = fs.realpathSync(directory);
    const manifest = JSON.parse(fs.readFileSync(path.join(resolved, 'package.json'), 'utf8'));
    if (typeof manifest.name !== 'string' || !manifest.name)
        throw new Error('Third-party package is missing its name.');
    return { directory: resolved, manifest };
}

function findPackageDirectory(file) {
    let directory = path.dirname(file);
    for (;;) {
        const manifestPath = path.join(directory, 'package.json');
        if (fs.existsSync(manifestPath)) {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            // Some libraries have a nested package.json with only "type".
            if (typeof manifest.name === 'string' && manifest.name) return directory;
        }
        const parent = path.dirname(directory);
        if (parent === directory) throw new Error(`Cannot identify bundled package: ${path.basename(file)}`);
        directory = parent;
    }
}

function resolvePackage(name, directory) {
    const searchPaths = require.resolve.paths(name) || [];
    const packageSearch = require('node:module').createRequire(path.join(directory, 'package.json'));
    // Resolve package roots directly: exports can prevent resolving package.json,
    // and an asset-only package may not have a JavaScript entry point.
    for (const base of [...(packageSearch.resolve.paths(name) || []), ...searchPaths]) {
        const candidate = path.join(base, name);
        if (fs.existsSync(path.join(candidate, 'package.json'))) return readPackage(candidate);
    }
    throw new Error(`Cannot resolve third-party package: ${name}`);
}

function resourceFile(resource) {
    if (typeof resource !== 'string') return undefined;
    const file = resource.slice(resource.lastIndexOf('!') + 1).split(/[?#]/, 1)[0];
    return path.isAbsolute(file) ? file : undefined;
}

function collectBundledFiles(compilation) {
    const files = new Set();
    const visited = new Set();
    const visit = (module) => {
        if (!module || visited.has(module)) return;
        visited.add(module);
        const file = resourceFile(module.resource || module.resourceResolveData?.path);
        if (file) files.add(file);
        if (module.rootModule) visit(module.rootModule);
        if (module.modules) for (const child of module.modules) visit(child);
    };
    for (const module of compilation.modules || []) {
        if (compilation.chunkGraph?.getNumberOfModuleChunks &&
            compilation.chunkGraph.getNumberOfModuleChunks(module) === 0) continue;
        visit(module);
    }
    return [...files].sort();
}

function readLegalFiles({ directory, manifest }, supplementalLicenses) {
    const entries = fs.readdirSync(directory).sort();
    const licenses = entries.filter((file) => licenseFile.test(file) &&
        fs.statSync(path.join(directory, file)).isFile());
    const notices = entries.filter((file) => noticeFile.test(file) &&
        fs.statSync(path.join(directory, file)).isFile());
    const files = [...licenses, ...notices].map((file) => ({
        file,
        text: fs.readFileSync(path.join(directory, file), 'utf8'),
    }));
    if (!licenses.length && manifest.name === 'python-shell') {
        const readme = fs.readFileSync(path.join(directory, 'README.md'), 'utf8');
        const match = /^#{1,2}\s+Licen[cs]e\s*\r?\n([\s\S]*?)(?=^#{1,2}\s|$(?![\s\S]))/im.exec(readme);
        if (match && /Permission is hereby granted/.test(match[1]))
            files.unshift({ file: 'README.md — License', text: match[1].trim() + '\n' });
    }
    if (!licenses.length && !files.some((file) => file.file.startsWith('README.md'))) {
        const supplement = supplementalLicenses[`${manifest.name}@${manifest.version}`];
        if (supplement) {
            files.unshift({ file: supplement.file || '补充 LICENSE', text: supplement.text, isSupplemental: true });
            if (supplement.note) files.push({ file: '补充 NOTICE', text: supplement.note });
            if (supplement.source) files.push({ file: '补充许可来源', text: supplement.source + '\n' });
        }
    }
    if (!files.some((file) => (licenseFile.test(file.file) || file.file.startsWith('README.md') || file.isSupplemental) &&
        typeof file.text === 'string' && file.text.trim()))
        throw new Error(`Missing complete license for ${manifest.name}@${manifest.version || 'unknown'}.`);
    if (manifest.name === '@vscode/codicons' &&
        (!licenses.includes('LICENSE') || !licenses.includes('LICENSE-CODE')))
        throw new Error('Codicons requires both LICENSE and LICENSE-CODE.');
    if (files.some((file) => !file.text.trim()))
        throw new Error(`Empty license or notice for ${manifest.name}@${manifest.version || 'unknown'}.`);
    return files;
}

function generateNotices({ root = path.resolve(__dirname, '..'), packageDirectory, bundledFiles, extraPackages = [],
    supplementalLicenses = {}, supplementalLicenseFiles = {} }) {
    if (!packageDirectory) throw new Error('packageDirectory is required.');
    root = path.resolve(root);
    packageDirectory = path.resolve(root, packageDirectory);
    supplementalLicenses = { ...supplementalLicenses };
    for (const [key, definition] of Object.entries(supplementalLicenses)) {
        if (!/^(@[^/]+\/[^@]+|[^@]+)@[^@]+$/.test(key) || typeof definition?.text !== 'string')
            throw new Error('Supplemental licenses require an exact package@version and license text.');
    }
    for (const [key, definition] of Object.entries(supplementalLicenseFiles)) {
        if (!/^(@[^/]+\/[^@]+|[^@]+)@[^@]+$/.test(key) || !definition?.licenseFile)
            throw new Error('Supplemental licenses require an exact package@version and licenseFile.');
        const file = path.resolve(root, definition.licenseFile);
        supplementalLicenses[key] = {
            file: path.basename(file),
            text: fs.readFileSync(file, 'utf8'),
            note: definition.noticeFile ? fs.readFileSync(path.resolve(root, definition.noticeFile), 'utf8') : undefined,
            source: definition.source,
        };
    }
    const packages = new Map();
    const expanded = new Set();
    const addPackage = (item, recursive = false) => {
        packages.set(item.directory, item);
        if (!recursive || expanded.has(item.directory)) return;
        expanded.add(item.directory);
        for (const name of Object.keys(item.manifest.dependencies || {}).sort()) {
            if (name.startsWith('@types/')) continue;
            addPackage(resolvePackage(name, item.directory), true);
        }
    };
    // The protocol is repository-owned but bundled into both deliverables.
    addPackage(readPackage(path.join(root, 'packages/protocol')));
    if (bundledFiles !== undefined) {
        for (const resource of bundledFiles) {
            const file = resourceFile(resource);
            if (!file || !/(?:^|[\\/])node_modules[\\/]/.test(file)) continue;
            const item = readPackage(findPackageDirectory(file));
            if (!item.manifest.name.startsWith('@types/')) addPackage(item);
        }
    } else {
        const manifest = readPackage(packageDirectory).manifest;
        for (const name of Object.keys(manifest.dependencies || {}).sort()) {
            if (name.startsWith('@types/')) continue;
            addPackage(resolvePackage(name, packageDirectory), true);
        }
    }
    for (const name of extraPackages) {
        if (name.startsWith('@types/')) continue;
        addPackage(resolvePackage(name, packageDirectory), true);
    }
    const records = [...packages.values()].map((item) => ({ ...item, files: readLegalFiles(item, supplementalLicenses) }));
    records.sort((left, right) => {
        const a = `${left.manifest.name}@${left.manifest.version}`;
        const b = `${right.manifest.name}@${right.manifest.version}`;
        return a < b ? -1 : a > b ? 1 : 0;
    });
    const sections = [];
    const seen = new Set();
    for (const { manifest, files } of records) {
        const signature = JSON.stringify([manifest.name, manifest.version, files]);
        if (seen.has(signature)) continue;
        seen.add(signature);
        const repository = typeof manifest.repository === 'string'
            ? manifest.repository : manifest.repository?.url;
        let source = (repository || manifest.homepage || `https://www.npmjs.com/package/${manifest.name}`)
            .replace(/^git\+/, '').replace(/^git:\/\//, 'https://');
        if (/^[^/:]+\/[^/]+$/.test(source)) source = `https://github.com/${source}`;
        if (manifest.name === '@cph/protocol')
            source = 'https://github.com/SSerxhs/excph/tree/excph/packages/protocol';
        const author = typeof manifest.author === 'string' ? manifest.author : manifest.author?.name;
        const license = manifest.name === '@vscode/codicons' ? 'CC-BY-4.0（图标内容）；MIT（代码）'
            : typeof manifest.license === 'string' ? manifest.license : manifest.license?.type || '见以下许可原文';
        const header = [
            `${manifest.name} ${manifest.version || '版本未注明'}`,
            `许可：${license}`,
            `来源：${source}`,
        ];
        if (author) header.push(`作者：${author}`);
        if (manifest.name === '@vscode/codicons')
            header.push('图标字体与样式由 Microsoft Corporation 及贡献者提供，exCPH 按原样复制。');
        sections.push(header.join('\n') + '\n\n' + files.map(({ file, text }) =>
            `--- ${file} ---\n${text.replace(/\r\n/g, '\n')}`).join('\n'));
    }
    return '第三方组件许可与归属\n\n以下列出本发布包所含组件的名称、版本、来源及许可原文。\n\n' +
        sections.join('\n\n========================================\n\n') + '\n';
}

class ThirdPartyNoticesPlugin {
    constructor(options) { this.options = options; }

    apply(compiler) {
        compiler.hooks.afterEmit.tap('ThirdPartyNoticesPlugin', (compilation) => {
            if (compilation.errors?.length) return;
            const contents = generateNotices({
                ...this.options,
                bundledFiles: [
                    ...collectBundledFiles(compilation),
                    ...(this.options.bundledFiles || []),
                ],
            });
            const target = this.options.outputPath || path.join(
                compilation.outputOptions.path,
                this.options.filename || 'THIRD-PARTY-NOTICES.txt',
            );
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, contents, 'utf8');
        });
    }
}

module.exports = { generateNotices, collectBundledFiles, ThirdPartyNoticesPlugin };
