// Local, read-only inspection of real statements. No browser and no submission.
// Download the listed HTML files with an HTTP client, then pass their directory.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const chromeRoot = path.join(root, 'packages/chrome');
const ts = require(require.resolve('typescript', { paths: [chromeRoot] }));
const { parseHTML } = require(require.resolve('linkedom', { paths: [chromeRoot] }));
require.extensions['.ts'] = (module, filename) => {
    const source = fs.readFileSync(filename, 'utf8');
    module._compile(ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
        fileName: filename,
    }).outputText, filename);
};
const { parseCurrentTask } = require('../packages/chrome/src/parser/index.ts');
const { detectAutomaticRcmp } = require('../packages/protocol/src/automaticChecker.ts');
const cases = [
    ['abc151_f', 'https://atcoder.jp/contests/abc151/tasks/abc151_f?lang=en', 'rcmp6'],
    ['abc292_f', 'https://atcoder.jp/contests/abc292/tasks/abc292_f?lang=en', 'rcmp9'],
    ['abc197_d', 'https://atcoder.jp/contests/abc197/tasks/abc197_d?lang=en', undefined],
    ['abc138_b', 'https://atcoder.jp/contests/abc138/tasks/abc138_b?lang=en', undefined],
    ['abc026_d', 'https://atcoder.jp/contests/abc026/tasks/abc026_d?lang=en', undefined],
    ['abc001_a', 'https://atcoder.jp/contests/abc001/tasks/abc001_1?lang=en', undefined],
    ['cf352d', 'https://codeforces.com/problemset/problem/352/D?locale=en', 'rcmp6'],
    ['cf153e', 'https://codeforces.com/problemset/problem/153/E?locale=en', 'rcmp4'],
];
const directory = path.resolve(process.argv[2] || '');
let inspected = 0;
for (const [name, address, expected] of cases) {
    const filename = path.join(directory, `${name}.html`);
    if (!fs.existsSync(filename)) {
        console.log(JSON.stringify({ name, url: address, status: 'not_downloaded' }));
        continue;
    }
    const document = parseHTML(fs.readFileSync(filename, 'utf8')).document;
    const url = new URL(address);
    const task = parseCurrentTask(document, url);
    const checker = detectAutomaticRcmp(task.outputFormat, task.tests, task.interactive);
    assert.equal(checker, expected, `${name}: unexpected checker`);
    inspected++;
    console.log(JSON.stringify({ name, url: address, samples: task.tests.length, outputFormat: Boolean(task.outputFormat), checker: checker || 'default' }));
    // Simulate a missing output section while retaining the actual page samples.
    for (const heading of Array.from(document.querySelectorAll('h3'))) {
        if (/^(?:Output|出力)$/.test(heading.textContent.trim())) heading.parentElement.remove();
    }
    document.querySelector('.output-specification')?.remove();
    const fallback = parseCurrentTask(document, url);
    assert.deepEqual(fallback.tests, task.tests, `${name}: optional section changed samples`);
    assert.equal(fallback.name, task.name);
    assert.equal(fallback.url, task.url);
    assert.equal(detectAutomaticRcmp(fallback.outputFormat, fallback.tests), undefined);
    if (checker) {
        assert.equal(detectAutomaticRcmp(task.outputFormat, [...task.tests, { output: '1.0000' }]), undefined);
        assert.equal(detectAutomaticRcmp(task.outputFormat, [...task.tests, { output: '1' }]), undefined);
        assert.equal(detectAutomaticRcmp(task.outputFormat, [...task.tests, { output: 'YES' }]), undefined);
        assert.equal(detectAutomaticRcmp(task.outputFormat, task.tests, true), undefined);
    }
}
assert.ok(inspected >= 3, 'Download at least three statements before inspecting.');
// Targeted controls for the optional parser: missing evidence, conflicting
// bounds, a stronger AND rule, a negated bound, and a nonliteral epsilon.
const samples = [{ output: '1.00000 -2.000000' }];
for (const [format, expected] of [
    ['absolute or relative error does not exceed 10^{-4}.', 'rcmp4'],
    ['绝对误差或相对误差不超过 0.000001。', 'rcmp6'],
    ['絶対誤差または相対誤差が 10^{-6} 以下。', 'rcmp6'],
    ['Absolute error at most 1e-6 or relative error at most 1e-6.', 'rcmp6'],
    ['Absolute error at most 1e-6 or relative error at most 1e-9.', undefined],
    ['Absolute and relative error must not exceed 1e-6.', undefined],
    ['Absolute or relative error must not be less than 1e-6.', undefined],
    ['Absolute or relative error at most 10^{-6}*n.', undefined],
    ['Absolute or relative error at most 0.0000010000000000000000001.', undefined],
]) assert.equal(detectAutomaticRcmp(format, samples), expected, format);
const { outputSectionText } = require('../packages/chrome/src/parser/outputFormat.ts');
for (const math of ['10<sup>−6</sup>', '$$$10^{-6}$$$', '<span class="katex"><math><annotation encoding="application/x-tex">10^{-6}</annotation></math><span>10−6</span></span>', '<span class="MathJax">10−6</span><script type="math/tex">10^{-6}</script>']) {
    const document = parseHTML(`<html><body><div>Absolute or relative error must not exceed ${math}.</div></body></html>`).document;
    assert.equal(detectAutomaticRcmp(outputSectionText(document.body), samples), 'rcmp6');
}
console.log(`Inspected ${inspected} real statements; missing-section and sample fallback checks passed.`);
