// Minimal reproductions of DOM structures observed in the in-app browser on
// 2026-10-23. Runs the production parser locally; this is not a live extension
// connection or a substitute for loading the original page in the browser.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const chromeRoot = path.join(root, 'packages/chrome');
const ts = require(require.resolve('typescript', { paths: [chromeRoot] }));
const { parseHTML } = require(require.resolve('linkedom', { paths: [chromeRoot] }));
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
}).outputText, filename);
const { parseCurrentTask } = require('../packages/chrome/src/parser/index.ts');
const formats = require('../packages/chrome/src/parser/outputFormat.ts');
const { detectAutomaticRcmp } = require('../packages/protocol/src/automaticChecker.ts');
const cm = (lines) => `<div data-code=""><button>复制内容</button><div class="cm-gutters">123456</div><div class="cm-content">${lines.map((line) => `<div class="cm-line">${line}</div>`).join('')}</div></div>`;
const cases = [
    { name: 'Codeforces 352D', url: 'https://codeforces.com/problemset/problem/352/D?locale=en', checker: 'rcmp6',
      html: `<div class="problem-statement"><div class="title">D. Jeff and Furik</div><div class="output-specification"><div class="section-title">Output</div><p>absolute or relative error doesn't exceed <span class="tex-span">10<sup class="upper-index"> - 6</sup></span>.</p></div><div class="sample-test"><div class="input"><pre>2<br>1 2<br></pre></div><div class="output"><pre>0.000000<br></pre></div><div class="input"><pre>5<br>3 5 2 4 1<br></pre></div><div class="output"><pre>13.000000<br></pre></div></div></div>`,
      tests: [{ input: '2\n1 2', output: '0.000000' }, { input: '5\n3 5 2 4 1', output: '13.000000' }] },
    { name: 'QOJ 3731', url: 'https://qoj.ac/problem/3731', checker: 'rcmp6',
      html: `<h1 class="page-header text-center">#3731. Toll</h1><article class="uoj-article top-buffer-md"><h2>Output</h2><p>absolute or relative error does not exceed <span class="MathJax_Preview"></span><span class="MathJax_SVG"><svg></svg><span class="MJX_Assistive_MathML"><math><msup><mn>10</mn><mrow><mo>−</mo><mn>6</mn></mrow></msup></math></span></span><script type="math/tex">10^{-6}</script>.</p><h2>Sample Input</h2><pre>3 3 2\n1 2 1 0\n2 3 1 0\n1 3 1 1\n3 3 2\n1 2 1 0\n2 3 1 0\n1 3 0 5</pre><h2>Sample Output</h2><pre>1.75000000\n2.00000000</pre></article>`,
      tests: [{ input: '3 3 2\n1 2 1 0\n2 3 1 0\n1 3 1 1\n3 3 2\n1 2 1 0\n2 3 1 0\n1 3 0 5', output: '1.75000000\n2.00000000' }] },
    { name: 'LibreOJ 1', url: 'https://loj.ac/p/1', checker: undefined,
      html: `<h1>#1. A + B 问题</h1><div class="_leftContainer_1rcs8_1"><div class="ui large header">输出格式</div><div class="_markdownContent_1lggv_1"><p>输出整数 <mjx-container class="MathJax" jax="CHTML" title=" a + b "><mjx-math></mjx-math><span class="copy"> a + b </span></mjx-container>。</p></div><div class="ui large header">样例</div><div class="_sampleInput_1rcs8_228"><pre><code>1 2</code></pre></div><div class="_sampleOutput_1rcs8_231"><pre><code>3</code></pre></div></div>`,
      tests: [{ input: '1 2', output: '3' }] },
    { name: 'Library Checker Static Range Sum', url: 'https://judge.yosupo.jp/problem/static_range_sum', checker: undefined,
      html: `<h2>Static Range Sum</h2><h2>Input</h2><pre>Input format, not a sample</pre><h2>Sample</h2><h3>#1</h3><pre><code>5 5\n1 10 100 1000 10000\n2 3\n0 3\n2 5\n3 4\n0 5\n</code></pre><pre><code>100\n111\n11100\n1000\n11111\n</code></pre>`,
      tests: [{ input: '5 5\n1 10 100 1000 10000\n2 3\n0 3\n2 5\n3 4\n0 5', output: '100\n111\n11100\n1000\n11111' }] },
    { name: 'PTA L1-002', url: 'https://pintia.cn/problem-sets/994805046380707840/exam/problems/type/7?problemSetProblemId=994805145370476544', checker: undefined,
      html: `<span class="text-darkest font-bold text-lg">L1-002 打印沙漏</span><div class="rendered-markdown"><h3>输出格式:</h3><p>打印沙漏并输出剩余符号数。</p><h3>输入样例:</h3>${cm(['19 *'])}<h3>输出样例:</h3>${cm(['*****', ' ***', '  *', ' ***', '*****', '2'])}</div>`,
      tests: [{ input: '19 *', output: '*****\n ***\n  *\n ***\n*****\n2' }] },
    { name: 'SPOJ TEST', url: 'https://www.spoj.com/problems/TEST/', checker: undefined,
      html: `<h2 id="problem-name">TEST - Life, the Universe, and Everything</h2><div id="problem-body"><h3>Example</h3><pre><strong>Input:</strong>\n1\n2\n88\n42\n99\n\n<strong>Output:</strong>\n1\n2\n88\n</pre></div>`,
      tests: [{ input: '1\n2\n88\n42\n99', output: '1\n2\n88' }] },
    { name: 'LeetCode Two Sum', url: 'https://leetcode.com/problems/two-sum/description/', checker: undefined,
      html: `<div data-qd-rendered-description data-track-load="description_content">${[
          ['nums = [2,7,11,15], target = 9', '[0,1]'], ['nums = [3,2,4], target = 6', '[1,2]'], ['nums = [3,3], target = 6', '[0,1]'],
      ].map(([input, output], index) => `<p><strong>Example ${index + 1}:</strong></p><p><strong>Input:</strong> <code>${input}</code></p><p><strong>Output:</strong> <code>${output}</code></p><p><strong>Explanation:</strong></p><p>Not sample data.</p>`).join('')}</div><p><strong>Input:</strong>Ignore comments</p><p><strong>Output:</strong>Ignore comments</p>`,
      tests: [{ input: 'nums = [2,7,11,15], target = 9', output: '[0,1]' }, { input: 'nums = [3,2,4], target = 6', output: '[1,2]' }, { input: 'nums = [3,3], target = 6', output: '[0,1]' }] },
];
for (const item of cases) {
    const document = parseHTML(`<html><head><title>${item.name}</title></head><body>${item.html}</body></html>`).document;
    const task = parseCurrentTask(document, new URL(item.url));
    assert.deepEqual(task.tests, item.tests, `${item.name}: all sample text, including whitespace`);
    assert.equal(detectAutomaticRcmp(task.outputFormat, task.tests), item.checker, item.name);
    const extract = formats.extractOutputFormat;
    let fallback;
    try { formats.extractOutputFormat = () => undefined; fallback = parseCurrentTask(document, new URL(item.url)); }
    finally { formats.extractOutputFormat = extract; }
    assert.deepEqual(fallback.tests, task.tests);
    assert.equal(fallback.name, task.name);
    assert.equal(detectAutomaticRcmp(fallback.outputFormat, fallback.tests), undefined);
    if (item.name === 'LibreOJ 1' || item.name === 'PTA L1-002') assert.ok(task.outputFormat, item.name);
    console.log(JSON.stringify({ name: item.name, samples: task.tests.length, checker: item.checker || 'default', fallbackPreservesSamples: true }));
}
console.log(`Verified ${cases.length} rendered-DOM reproductions and ${cases.reduce((sum, item) => sum + item.tests.length, 0)} sample pairs.`);

// Regression guard for a blank visual line represented by a lone <br>:
// keep one empty line and one group ID, without changing plain-pre <br> support.
const blankLineDocument = parseHTML(`<html><body><div class="problem-statement"><div class="title">A. Blank line</div><div class="sample-test"><div class="input"><pre><div class="test-example-line test-example-line-1">A</div><div class="test-example-line test-example-line-1"><br></div><div class="test-example-line test-example-line-2">B</div></pre></div><div class="output"><pre>ok</pre></div></div></div></body></html>`).document;
const blankLineTask = parseCurrentTask(blankLineDocument, new URL('https://codeforces.com/contest/2149/problem/A'));
assert.equal(blankLineTask.tests[0].input, 'A\n\nB');
assert.deepEqual(blankLineTask.tests[0].sampleGroups.input, { text: 'A\n\nB', groups: [1, 1, 2] });
console.log('Verified Codeforces lone-br blank-line text and group IDs.');
