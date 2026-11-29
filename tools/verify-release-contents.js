#!/usr/bin/env node
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { auditArchive } = require('./release-hygiene.cjs');
const { assertVsCodeIdentity, assertBrowserIdentity } = require('./upgrade-identity.cjs');

const root = path.resolve(__dirname, '..');
const vscodeManifest = readJson(
    path.join(root, 'packages', 'vscode', 'package.json'),
);
assertVsCodeIdentity(vscodeManifest);
assertBrowserIdentity(readJson(path.join(root, 'packages', 'chrome', 'manifest-chrome.partial.json')));
const vscodeVersion = vscodeManifest.version;
const browserVersion = readJson(
    path.join(root, 'packages', 'chrome', 'package.json'),
).version;
const manifestVersion = readJson(
    path.join(root, 'packages', 'chrome', 'manifest.partial.json'),
).version;
if (browserVersion !== manifestVersion) {
    throw new Error(
        `Browser package version ${browserVersion} does not match manifest ${manifestVersion}.`,
    );
}
const candidates = [
    path.join(
        root,
        'packages',
        'vscode',
        `competitive-programming-helper-${vscodeVersion}.vsix`,
    ),
    path.join(root, 'packages', 'chrome', 'chrome', 'extension.zip'),
    path.join(root, 'packages', 'chrome', 'source-code.zip'),
].filter((file) => fs.existsSync(file));

const forbidden = [
    /(?:^|[\\/])(?:window-broker\.secret|browser-authorization\.json)(?:\.[^\\/\r\n]+)?\r?$/im,
];
const productionOnly = [
    /live-submit-tests/i,
    /confirm-live-submit/i,
    /EXCPH_LIVE_TEST_FIXTURE/i,
];

for (const archive of candidates) {
    const sourceOnly = archive.endsWith('source-code.zip');
    auditArchive(fs.readFileSync(archive), { label: archive, sourceOnly });
    const listing = execFileSync('tar', ['-tf', archive], {
        encoding: 'utf8',
        windowsHide: true,
    });
    const match = (sourceOnly ? forbidden : [...forbidden, ...productionOnly])
        .find((pattern) => pattern.test(listing));
    if (match) {
        throw new Error(
            `Release archive contains prohibited development or authorization files: ${archive}`,
        );
    }
    if (archive.endsWith('.vsix')) {
        if (!listing.split(/\r?\n/).includes('extension/dist/window-broker.js'))
            throw new Error(
                'VSIX is missing the standalone multi-window broker.',
            );
        const packaged = JSON.parse(
            execFileSync('tar', ['-xOf', archive, 'extension/package.json'], {
                encoding: 'utf8',
                windowsHide: true,
            }),
        );
        assertVsCodeIdentity(packaged);
        if (packaged.version !== vscodeVersion)
            throw new Error(
                `VSIX version ${packaged.version} does not match ${vscodeVersion}.`,
            );
        for (const file of ['testlib-LICENSE.txt', 'testlib-NOTICE.txt']) {
            const source = fs.readFileSync(path.join(root, 'packages/vscode/third-party', file));
            const included = execFileSync('tar', ['-xOf', archive, `extension/third-party/${file}`], {
                windowsHide: true,
            });
            if (!included.equals(source)) throw new Error(`VSIX testlib notice mismatch: ${file}`);
        }
        for (const file of ['windows/memory-runner.c', 'win32-x64/memory-runner.exe', 'win32-x64/build.json', 'README.md', 'third-party/NOTICE.md', 'third-party/COPYING.MinGW-w64-runtime.txt', 'third-party/COPYING.RUNTIME.GCC.txt', 'third-party/COPYING3.GCC.txt']) {
            const source = fs.readFileSync(path.join(root, 'packages/vscode/native', file));
            const included = execFileSync('tar', ['-xOf', archive, `extension/native/${file}`], { windowsHide: true });
            if (!included.equals(source)) throw new Error(`VSIX memory runner mismatch: ${file}`);
        }
        const checkerFiles = [
            'win32-x64/testlib-checker.exe',
            'win32-x64/testlib-checker.build.json',
            'testlib/driver.cpp',
            'testlib/README.md',
            'testlib/upstream/testlib.h',
            ...['fcmp', 'lcmp', 'wcmp', 'ncmp', 'nyesno', 'rcmp4', 'rcmp6', 'rcmp9']
                .map(name => `testlib/upstream/checkers/${name}.cpp`),
        ];
        for (const file of checkerFiles) {
            const source = fs.readFileSync(path.join(root, 'packages/vscode/native', file));
            const included = execFileSync('tar', ['-xOf', archive, `extension/native/${file}`], {
                windowsHide: true,
                maxBuffer: 8 * 1024 * 1024,
            });
            if (!included.equals(source)) throw new Error(`VSIX testlib checker mismatch: ${file}`);
        }
    }
    if (archive.endsWith('extension.zip')) {
        const packaged = JSON.parse(
            execFileSync('tar', ['-xOf', archive, 'manifest.json'], {
                encoding: 'utf8',
                windowsHide: true,
            }),
        );
        assertBrowserIdentity(packaged);
        if (packaged.version !== browserVersion)
            throw new Error(
                `Browser ZIP version ${packaged.version} does not match ${browserVersion}.`,
            );
    }
}

console.log(`Verified ${candidates.length} release archives.`);

function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}
