const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '../packages/vscode/native');
const source = path.join(root, 'windows/memory-runner.c');
const target = path.join(root, 'win32-x64/memory-runner.exe');
const manifest = path.join(root, 'win32-x64/build.json');
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sourceHash = hash(source);
if (fs.existsSync(target) && fs.existsSync(manifest)) {
    const previous = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    if (previous.sourceSha256 === sourceHash && previous.binarySha256 === hash(target)) {
        console.log('Verified bundled Windows memory runner.');
        process.exit(0);
    }
}
if (process.platform !== 'win32') throw new Error('Rebuild the Windows memory runner on Windows with EXCPH_NATIVE_CC pointing to MinGW-w64 GCC.');
fs.mkdirSync(path.dirname(target), { recursive: true });
execFileSync(process.env.EXCPH_NATIVE_CC || 'gcc', [source, '-o', target,
    '-std=c11', '-Os', '-s', '-municode', '-static-libgcc', '-Wl,--no-insert-timestamp', '-lpsapi'],
{ stdio: 'inherit', windowsHide: true });
fs.writeFileSync(manifest, JSON.stringify({ sourceSha256: sourceHash, binarySha256: hash(target) }, null, 2) + '\n');
console.log('Built Windows memory runner.');
