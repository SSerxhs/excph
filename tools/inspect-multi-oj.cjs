// Inspect saved HTTP responses with production parsers, without a browser.
// Usage: node tools/inspect-multi-oj.cjs <directory with downloads.json>
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const chromeRoot = path.join(root, 'packages/chrome');
const ts = require(require.resolve('typescript', { paths: [chromeRoot] }));
const { parseHTML, DOMParser } = require(require.resolve('linkedom', { paths: [chromeRoot] }));
global.DOMParser = DOMParser;
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
}).outputText, filename);
const { parseCurrentTask } = require('../packages/chrome/src/parser/index.ts');
const formatModule = require('../packages/chrome/src/parser/outputFormat.ts');
const { detectAutomaticRcmp } = require('../packages/protocol/src/automaticChecker.ts');
const { buildCodeChefTask } = require('../packages/chrome/src/parser/codechef.ts');
const { buildNowcoderPracticeTask } = require('../packages/chrome/src/parser/nowcoder.ts');
const directory = path.resolve(process.argv[2] || '');
const downloads = ['downloads.json', 'extra-downloads.json'].flatMap((name) => {
    const file = path.join(directory, name);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
});
const read = (row) => fs.readFileSync(row.file, 'utf8').replace(/\r\r\n/g, '\n').replace(/\r\n?/g, '\n');
const expected = {
    atcoder6: ['rcmp6', ['0.500000000000000000', '0.707106781186497524', '6.726812023536805158']],
    atcoder9: ['rcmp9', ['1.03527618041008295791']],
    luogu_float: ['rcmp6', ['0.500000000000000000', '0.707106781186497524', '6.726812023536805158']],
    luogu_int: ['default', ['50']],
    nowcoder_float: ['rcmp6', ['6.0000000000', '-0.8888888889']],
    nowcoder_int: ['default', ['28', '0']],
    nowcoder_practice: ['default', ['2\n0\n0']],
    codechef_float: ['rcmp6', ['0.266667\n0.0000001']],
    kattis_float: ['default', ['12', '912']],
    kattis_sok: ['rcmp4', ['0.000000 0.000000 0.000000', '0.000000 3.000000 6.000000', '0.000000 1.666667 14.666667']],
    kattis_fence: ['default', ['1', '4']],
    kattis_grass: ['rcmp6', ['112.0000000', '16.6796025']],
    uoj_int: ['default', ['5']],
    hydro_int: ['default', ['3', '7']],
    hdu_int: ['default', ['2']],
};
const mandatory = (task) => ({ name: task.name, url: task.url, interactive: task.interactive,
    timeLimit: task.timeLimit, memoryLimit: task.memoryLimit, tests: task.tests,
    oj: task.cph.oj, problemId: task.cph.problemId, canonicalUrl: task.cph.canonicalUrl });
const results = [];
for (const row of downloads) {
    if (/_api$/.test(row.name) || ['codechef_light', 'codechef_flow'].includes(row.name)) continue;
    const result = { name: row.name, url: row.url, http: row.status };
    if (row.status !== 200 || /login=1/.test(row.final_url || '') || /Just a moment/.test(row.title || '')) {
        result.status = /login=1/.test(row.final_url || '') ? 'login_required' : 'http_unavailable';
        results.push(result); continue;
    }
    const document = parseHTML(read(row)).document;
    const url = new URL(row.url);
    const parse = () => {
        const apiName = row.name === 'codechef_float' ? 'codechef_api' : row.name === 'nowcoder_practice' ? 'nowcoder_api' : undefined;
        const api = downloads.find((item) => item.name === apiName && item.status === 200);
        const task = api ? (row.name === 'codechef_float' ? buildCodeChefTask : buildNowcoderPracticeTask)(JSON.parse(read(api)), url) : parseCurrentTask(document, url);
        if (!task.outputFormat) task.outputFormat = formatModule.extractOutputFormat(document, url);
        return task;
    };
    try {
        const task = parse();
        const checker = detectAutomaticRcmp(task.outputFormat, task.tests, task.interactive) || 'default';
        const wanted = expected[row.name];
        assert.ok(wanted, `Add an independently checked expected result for ${row.name}`);
        assert.equal(checker, wanted[0], `${row.name}: checker`);
        assert.deepEqual(task.tests.map((test) => test.output.trim()), wanted[1], `${row.name}: outputs`);
        // Disable all optional metadata readers and compare mandatory fields.
        const savedExtract = formatModule.extractOutputFormat;
        const savedHtml = formatModule.outputFormatFromHtml;
        let baseline;
        try {
            formatModule.extractOutputFormat = () => undefined;
            formatModule.outputFormatFromHtml = () => undefined;
            baseline = parse();
        } finally {
            formatModule.extractOutputFormat = savedExtract;
            formatModule.outputFormatFromHtml = savedHtml;
        }
        assert.deepEqual(mandatory(task), mandatory(baseline), `${row.name}: optional metadata changed mandatory data`);
        assert.equal(detectAutomaticRcmp(baseline.outputFormat, baseline.tests), undefined);
        Object.assign(result, { status: 'verified', title: task.name, samples: task.tests.length,
            outputFormat: Boolean(task.outputFormat), checker, fallbackPreservesTask: true });
        if (task.outputFormat) {
            assert.ok(!/Sample Input|Sample Output|0\.266667|6\.0000000000|112\.0000000/.test(task.outputFormat), `${row.name}: output section included samples`);
        }
    } catch (error) {
        if (error.code === 'ERR_ASSERTION') throw error;
        Object.assign(result, { status: 'not_verified', error: error.message,
            pre: document.querySelectorAll('pre').length });
    }
    results.push(result);
}
// A sample explanation must never supply an otherwise missing tolerance.
for (const tail of ['<table class="sample"><tr><td>absolute or relative error at most 1e-6</td></tr></table>', '<pre><code class="language-input1">absolute or relative error at most 1e-6</code></pre>']) {
    const doc = parseHTML(`<html><body><article><h2>Output</h2><p>Print the answer.</p>${tail}</article></body></html>`).document;
    assert.equal(detectAutomaticRcmp(formatModule.extractOutputFormat(doc, new URL('https://hydro.ac/p/H1000')), [{ output: '1.00000' }]), undefined);
}
assert.equal(detectAutomaticRcmp('Absolute or relative error 1e-6 or greater will be accepted.', [{ output: '1.00000' }]), undefined);
const summary = results.reduce((counts, result) => { counts[result.status] = (counts[result.status] || 0) + 1; return counts; }, {});
fs.writeFileSync(path.join(directory, 'verified-results.json'), JSON.stringify({ summary, results }, null, 2));
results.forEach((result) => console.log(JSON.stringify(result)));
console.log(JSON.stringify({ summary }));
