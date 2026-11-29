#!/usr/bin/env node
const { execSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { createSourceBundle } = require('../../tools/create-source-bundle.cjs');

// Helper to run shell commands and log output
const run = (cmd) => {
    try {
        execSync(cmd, { stdio: 'inherit' });
    } catch (e) {
        console.error(`Failed to execute: ${cmd}`);
        process.exit(1);
    }
};

// Helper to clean and create directories
const resetDir = (dir) => {
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
};

console.log('Creating extension packages...');

// 1. Build project
console.log('Executing npm webpack script...');
run('npm run webpack');

const targets = [{ name: 'chrome', partial: 'manifest-chrome.partial.json' }];

targets.forEach((target) => {
    console.log(`Processing ${target.name}...`);
    resetDir(target.name);

    const baseManifest = JSON.parse(
        fs.readFileSync('manifest.partial.json', 'utf8'),
    );
    const targetManifest = JSON.parse(fs.readFileSync(target.partial, 'utf8'));
    fs.writeFileSync(
        'manifest.json',
        JSON.stringify({ ...baseManifest, ...targetManifest }, null, 2),
    );

    const zipPath = path.join(target.name, 'extension.zip');
    if (process.platform === 'win32') {
        run(`tar -a -cf ${zipPath} dist manifest.json icon-48.png LICENSE third-party`);
    } else {
        run(`zip -r ${zipPath} dist manifest.json icon-48.png LICENSE third-party`);
    }

    // Unpack for preview
    const unpackPath = path.join(target.name, 'unpacked');
    fs.mkdirSync(unpackPath, { recursive: true });
    if (process.platform === 'win32') {
        run(`tar -xf ${zipPath} -C ${unpackPath}`);
    } else {
        run(`unzip -o ${zipPath} -d ${unpackPath}`);
    }
});

// Cleanup temp manifest
if (fs.existsSync('manifest.json')) fs.unlinkSync('manifest.json');

// 2. Include the complete matching workspace source and build scripts.
console.log('Creating source-code.zip...');
fs.writeFileSync('source-code.zip', createSourceBundle(path.resolve(__dirname, '../..')));

console.log('Done.');
