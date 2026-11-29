import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, parseHTML } from 'linkedom';
import { findPdfStatementUrl, parseCurrentTask, parseCurrentTaskWithOptions, parserForUrl } from '../parser';
import { allowedPdfStatementUrl, parserPageUrl } from '../parser/pdfUrl';
import { parseMemoryLimit, parseTimeLimit } from '../parser/dom';
import { parsePdfSampleLayout, parsePdfSampleText } from '../parser/pdf';
import { buildCodeChefTask } from '../parser/codechef';
import { buildNowcoderPracticeTask } from '../parser/nowcoder';
import { detectAutomaticRcmp } from '@cph/protocol';
import { extractOutputFormat, outputFormatFromHtml } from '../parser/outputFormat';
import {
    buildVirtualJudgeTask,
    parseVirtualJudgeDetailDocument,
    parseVirtualJudgeSamples,
    selectVirtualJudgeDescription,
} from '../parser/virtualjudge';

const parse = (url: string, html: string) =>
    parseCurrentTask(
        parseHTML(html).document as unknown as Document,
        new URL(url),
    );

test('output section stops before sample tables, Hydro sample code and nested later sections', () => {
    for (const sample of ['<table class="sample"><tr><td>absolute or relative error at most 1e-6</td></tr></table>', '<pre><code class="language-input1">absolute or relative error at most 1e-6</code></pre>', '<section><h3>Sample Explanation</h3><p>absolute or relative error at most 1e-6</p></section>']) {
        const html = `<html><body><article><div><h2>Output</h2></div><p>Print the answer.</p>${sample}</article></body></html>`;
        const document = parseHTML(html).document as unknown as Document;
        const format = extractOutputFormat(document, new URL('https://open.kattis.com/problems/grassseed'));
        assert.equal(format, 'Print the answer.');
        assert.equal(detectAutomaticRcmp(format, [{ output: '1.00000' }]), undefined);
    }
    const uoj = parseHTML('<html><body><article><h3>输出格式</h3><p>输出一个整数。</p><h3>样例一</h3><h4>input</h4><pre>1</pre><h4>output</h4><pre>2</pre></article></body></html>').document as unknown as Document;
    assert.equal(extractOutputFormat(uoj, new URL('https://uoj.ac/problem/1')), '输出一个整数。');
});

test('Nowcoder isolates output description from repeated sample headings and restores equation source', () => {
    const document = parseHTML('<html><body><div class="subject-describe"><h2>输出描述:</h2><pre>绝对误差或相对误差不超过 <img src="https://hr.nowcoder.com/equation?tex=10%5E%7B-6%7D" alt="10^{-6}"></pre><div class="question-oi"><h2>输出</h2><pre>2.00000</pre></div></div></body></html>').document as unknown as Document;
    const format = extractOutputFormat(document, new URL('https://ac.nowcoder.com/acm/contest/94114/F'));
    assert.equal(detectAutomaticRcmp(format, [{ output: '1.00000' }]), 'rcmp6');
    assert.ok(!format?.includes('2.00000'));
});

test('structured HTML output descriptions remain optional when DOM parsing fails', () => {
    const previous = globalThis.DOMParser;
    globalThis.DOMParser = DOMParser as unknown as typeof globalThis.DOMParser;
    try {
        assert.equal(outputFormatFromHtml('<p>Output one integer.</p>'), 'Output one integer.');
        const task = buildCodeChefTask({ problem_name: 'Test', body: '<h3>Output</h3><p>Absolute or relative error at most 1e-6.</p><h3>Explanation</h3><p>Do not include this.</p>', problemComponents: { sampleTestCases: [{ input: '1', output: '1.00000' }] } }, new URL('https://www.codechef.com/problems/CHDOGS'));
        assert.equal(detectAutomaticRcmp(task.outputFormat, task.tests), 'rcmp6');
        assert.ok(!task.outputFormat?.includes('Do not include'));
        const fallback = buildCodeChefTask({ body: 'x'.repeat(65537), problemComponents: { sampleTestCases: [{ input: '1', output: '1.00000' }] } }, new URL('https://www.codechef.com/problems/CHDOGS'));
        assert.equal(fallback.outputFormat, undefined);
        assert.equal(fallback.tests[0].output, '1.00000');
    } finally { globalThis.DOMParser = previous; }
});

test('optional output section handles raw TeX, superscripts and rendered math once', () => {
    for (const math of ['10<sup>−6</sup>', '$$$10^{-6}$$$', '<span class="katex"><span>10−6</span><math><annotation encoding="application/x-tex">10^{-6}</annotation></math></span>', '<span class="MathJax">10−6</span><script type="math/tex">10^{-6}</script>']) {
        const task = parse('https://codeforces.com/problemset/problem/352/D', `<div class="problem-statement"><div class="title">D. Test</div><div class="output-specification"><div class="section-title">Output</div><p>Absolute or relative error must not exceed ${math}.</p></div><div class="sample-test"><div class="input"><pre>1</pre></div><div class="output"><pre>1.00000</pre></div></div><div class="note">1e-9</div></div>`);
        assert.equal(detectAutomaticRcmp(task.outputFormat, task.tests), 'rcmp6');
    }
});

test('missing, broken or oversized optional metadata never changes mandatory parsing', () => {
    const base = '<div class="problem-statement"><div class="title">D. Test</div><div class="sample-test"><div class="input"><pre>1</pre></div><div class="output"><pre>1.00000</pre></div></div>OPTIONAL</div>';
    const url = 'https://codeforces.com/problemset/problem/352/D';
    for (const optional of ['', '<div class="output-specification">'+ 'x'.repeat(70000) +'</div>', '<div class="output-specification">Absolute or relative error must not exceed <mjx-container>10−6</mjx-container>.</div>', '<script id="lentille-context">{broken</script>']) {
        const task = parse(url, base.replace('OPTIONAL', optional));
        assert.equal(task.name, 'D. Test');
        assert.deepEqual(task.tests, [{ input: '1', output: '1.00000' }]);
        assert.equal(detectAutomaticRcmp(task.outputFormat, task.tests), undefined);
    }
    const document = parseHTML('<div class="problem-statement"></div>').document as unknown as Document;
    document.querySelector = () => { throw new Error('DOM unavailable'); };
    assert.equal(extractOutputFormat(document, new URL(url)), undefined);
});

test('Codeforces parser extracts limits, samples, files and submission identity', () => {
    const task = parse(
        'https://codeforces.com/problemset/problem/4/A?locale=en',
        `<html><head><title>Watermelon</title></head><body>
        <div class="problem-statement"><div class="header">
          <div class="title">A. Watermelon</div>
          <div class="time-limit">time limit per test <span>2 seconds</span></div>
          <div class="memory-limit">memory limit per test <span>256 megabytes</span></div>
          <div class="input-file">input <span>input.txt</span></div>
          <div class="output-file">output <span>output.txt</span></div>
        </div><div class="sample-test">
          <div class="input"><pre><div class="test-example-line">8</div></pre></div>
          <div class="output"><pre><div class="test-example-line">YES</div></pre></div>
        </div></div></body></html>`,
    );
    assert.equal(task.name, 'A. Watermelon');
    assert.equal(task.timeLimit, 2000);
    assert.equal(task.memoryLimit, 256);
    assert.deepEqual(task.tests, [{ input: '8', output: 'YES' }]);
    assert.deepEqual(task.input, { type: 'file', fileName: 'input.txt' });
    assert.equal(task.cph.oj, 'codeforces');
    assert.equal(task.cph.problemId, '4A');
    assert.equal(task.cph.contestId, '4');
    assert.equal(task.cph.index, 'A');
    assert.equal(
        task.cph.canonicalUrl,
        'https://codeforces.com/problemset/problem/4/A',
    );
});

test('Codeforces keeps per-line subcase IDs, empty lines and output metadata', () => {
    const input = '2\n3\n1 2 3\n\n1\n4';
    const output = '6\n4';
    const lines = (text: string, groups: number[]) => text.split('\n')
        .map((line, i) => `<div class="test-example-line test-example-line-${groups[i]} test-example-line-${groups[i] % 2 ? 'odd' : 'even'}">${line}</div>`).join('');
    const task = parse('https://codeforces.com/contest/2149/problem/A',
        `<div class="problem-statement"><div class="title">A. Test</div>
        <div class="sample-test"><div class="input"><pre>${lines(input, [0, 1, 1, 1, 2, 2])}</pre></div>
        <div class="output"><pre>${lines(output, [1, 2])}</pre></div></div></div>`);
    assert.deepEqual(task.tests, [{ input, output, sampleGroups: {
        input: { text: input, groups: [0, 1, 1, 1, 2, 2] },
        output: { text: output, groups: [1, 2] },
    } }]);
});

test('Codeforces drops conflicting group metadata without losing sample text', () => {
    const task = parse('https://codeforces.com/problemset/problem/2149/A',
        `<div class="problem-statement"><div class="title">A. Test</div>
        <div class="sample-test"><div class="input"><pre>
        <div class="test-example-line test-example-line-1 test-example-line-even">7</div>
        </pre></div><div class="output"><pre>8</pre></div></div></div>`);
    assert.deepEqual(task.tests, [{ input: '7', output: '8' }]);
});

test('Codeforces leaves samples without settestcase boundaries uncolored', () => {
    for (const classes of [
        ['test-example-line-odd', 'test-example-line-even'],
        ['test-example-line-1 test-example-line-odd', 'test-example-line-1 test-example-line-odd'],
        ['test-example-line-0 test-example-line-even', 'test-example-line-0 test-example-line-even'],
    ]) {
        const task = parse('https://codeforces.com/problemset/problem/1/A',
            `<div class="problem-statement"><div class="title">A. Test</div><div class="sample-test">
            <div class="input"><pre><div class="test-example-line ${classes[0]}">1</div><div class="test-example-line ${classes[1]}">2</div></pre></div>
            <div class="output"><pre>3</pre></div></div></div>`);
        assert.deepEqual(task.tests, [{ input: '1\n2', output: '3' }]);
    }
});

test('Luogu parser prefers page JSON metadata without making a network request', () => {
    const task = parse(
        'https://www.luogu.com.cn/contest/88/problem/P1000',
        `<html><head><title>洛谷</title></head><body>
        <script id="lentille-context" type="application/json">${JSON.stringify({
            data: {
                contest: { name: '入门赛' },
                problem: {
                    pid: 'P1000',
                    name: '超级玛丽游戏',
                    limits: { time: [1000, 2000], memory: [131072, 262144] },
                    samples: [['1\n', '2\n']],
                },
            },
        })}</script></body></html>`,
    );
    assert.equal(task.name, 'P1000 超级玛丽游戏');
    assert.equal(task.group, '入门赛');
    assert.equal(task.timeLimit, 2000);
    assert.equal(task.memoryLimit, 256);
    assert.equal(task.cph.contestId, '88');
});

test('Nowcoder parser reads all paired samples from the visible page', () => {
    const task = parse(
        'https://ac.nowcoder.com/acm/contest/139659/A',
        `<html><body><div class="terminal-topic-title">小月的材料</div>
        <div class="question-intr">时间限制：C/C++/Rust/Pascal 1秒，其他语言2秒 空间限制：C/C++/Rust/Pascal 256 M，其他语言512 M</div>
        <div class="question-oi"><div class="question-oi-bd">
          <div class="question-oi-mod"><h2>输入</h2><pre>2 7 4</pre></div>
          <div class="question-oi-mod"><h2>输出</h2><pre>28</pre></div>
          <div class="question-oi-mod"><h2>说明</h2><pre>不能算作输出</pre></div>
        </div></div>
        <div class="question-oi"><div class="question-oi-bd">
          <div class="question-oi-mod"><h2>输入</h2><pre>4 4 4</pre></div>
          <div class="question-oi-mod"><h2>输出</h2><pre>0</pre></div>
        </div></div>
        <div class="js-sample-io"><textarea data-type="input">2 7 4</textarea><textarea data-type="output">28</textarea></div>
        <div class="js-sample-io"><textarea data-type="input">4 4 4</textarea><textarea data-type="output">0</textarea></div>
        </body></html>`,
    );
    assert.equal(task.tests.length, 2);
    assert.deepEqual(task.tests, [
        { input: '2 7 4', output: '28' },
        { input: '4 4 4', output: '0' },
    ]);
    assert.equal(task.memoryLimit, 512);
    assert.equal(task.timeLimit, 2000);
    assert.equal(task.cph.problemId, '139659A');
});

test('Nowcoder practice parser uses official terminal metadata', () => {
    const task = buildNowcoderPracticeTask(
        {
            code: 0,
            data: {
                question: {
                    title: 'MoonLight的运算问题',
                    timeLimit: 1,
                    memoryLimit: 262144,
                    samples: [{ input: '3\n2\n1 1', output: '2' }],
                },
                codingProblem: {
                    title: 'MoonLight的运算问题',
                    timeLimit: 1,
                    memoryLimit: 262144,
                },
            },
        },
        new URL(
            'https://www.nowcoder.com/practice/0bd9ece6af5e47e4ba54a40217dccdfe?channelPut=tracker2',
        ),
    );
    assert.equal(task.name, 'MoonLight的运算问题');
    assert.equal(task.group, '牛客题霸');
    assert.equal(task.timeLimit, 1000);
    assert.equal(task.memoryLimit, 256);
    assert.deepEqual(task.tests, [{ input: '3\n2\n1 1', output: '2' }]);
    assert.equal(task.cph.problemId, '0bd9ece6af5e47e4ba54a40217dccdfe');
    assert.equal(task.cph.parser, 'cph-browser/nowcoder-practice-api');
});

test('heading parser supports AtCoder', () => {
    const atcoder = parse(
        'https://atcoder.jp/contests/abc350/tasks/abc350_a?lang=en',
        `<html><body><span class="h2">A - Past ABCs <a>Editorial</a></span><div class="contest-name">AtCoder Beginner Contest 350</div>
        <p>Time Limit: 2 sec / Memory Limit: 1024 MiB</p>
        <div id="task-statement"><span class="lang">
          <span class="lang-ja">
            <h3>入力</h3><pre>入力形式</pre>
            <h3>入力例 1</h3><pre>ABC349</pre>
            <h3>出力例 1</h3><pre>Yes</pre>
          </span>
          <span class="lang-en">
            <h3>Input</h3><pre>must not become a sample</pre>
            <h3>Sample Input 1</h3><pre>ABC349</pre>
            <h3>Sample Output 1</h3><pre>Yes</pre>
            <h3>Sample Input 2</h3><pre>ABC350</pre>
            <h3>Sample Output 2</h3><pre>No</pre>
          </span>
        </span></div></body></html>`,
    );
    assert.equal(atcoder.tests[0].input, 'ABC349');
    assert.equal(atcoder.tests[0].output, 'Yes');
    assert.equal(atcoder.tests[1].input, 'ABC350');
    assert.equal(atcoder.tests[1].output, 'No');
    assert.equal(atcoder.tests.length, 2);
    assert.equal(atcoder.name, 'A - Past ABCs');
    assert.equal(atcoder.timeLimit, 2000);
    assert.equal(atcoder.memoryLimit, 1024);
    assert.equal(atcoder.cph.oj, 'atcoder');
    assert.equal(atcoder.cph.index, 'a');
});

test('generic parser supports QOJ and visible PTA problem pages', () => {
    const qoj = parse(
        'https://qoj.ac/problem/112/statement/default',
        `<html><head><title>Bulldozer - Problem - QOJ.ac</title></head><body>
        <header><h1><a><img alt="Logo"></a> QOJ</h1></header>
        <h1 class="page-header text-center">#112. Bulldozer</h1><div>Time Limit: 2 s Memory Limit: 512 MB</div>
        <h3>Sample Input</h3><pre>3</pre><h3>Sample Output</h3><pre>6</pre></body></html>`,
    );
    assert.equal(qoj.cph.oj, 'qoj');
    assert.equal(qoj.name, '#112. Bulldozer');
    assert.equal(qoj.tests[0].output, '6');
    const uoj = parse(
        'https://uoj.ac/problem/1',
        `<html><head><title>A + B Problem - 题目 - Universal Online Judge</title></head><body>
        <h1>Universal Online Judge</h1>
        <h1 class="page-header text-center">#1. A + B Problem</h1>
        <article class="uoj-article"><h3>样例一</h3>
        <h4>input</h4><pre>2 3</pre>
        <h4>output</h4><pre>5</pre>
        <p><strong>时间限制</strong>：1 s</p>
        <p><strong>空间限制</strong>：256 MB</p></article></body></html>`,
    );
    assert.equal(uoj.cph.oj, 'qoj');
    assert.equal(uoj.cph.canonicalUrl, 'https://uoj.ac/problem/1');
    assert.equal(uoj.name, '#1. A + B Problem');
    assert.deepEqual(uoj.tests, [{ input: '2 3', output: '5' }]);
    const qojContest = parse(
        'https://qoj.ac/contest/851/problem/2868',
        `<html><body><header><h1>QOJ</h1></header>
        <div class="page-header row"><h1 class="col-md-3 text-left"><small>Universal Cup</small></h1>
        <h1 class="col-md-7 text-center">A. Contest Problem</h1></div>
        <h3>Sample Input</h3><pre>1</pre><h3>Sample Output</h3><pre>2</pre></body></html>`,
    );
    assert.equal(qojContest.name, 'A. Contest Problem');
    assert.equal(qojContest.group, 'Universal Cup');
    const qojNestedExample = parse(
        'https://qoj.ac/contest/3936/problem/906/statement/zh_cn',
        `<html><body><header><h1>QOJ</h1></header>
        <h1 class="page-header text-center">#906. 强连通分量</h1>
        <h2>Input</h2><pre>N M (this is the format, not a sample)</pre>
        <h2>Output</h2><pre>K (this is the format, not a sample)</pre>
        <h2>Example</h2>
        <h3>Input</h3><div class="highlight"><pre>6 7
1 4</pre></div>
        <h3>Output</h3><div class="highlight"><pre>4
1 5</pre></div>
        <h2>Note</h2></body></html>`,
    );
    assert.equal(qojNestedExample.name, '#906. 强连通分量');
    assert.deepEqual(qojNestedExample.tests, [
        { input: '6 7\n1 4', output: '4\n1 5' },
    ]);
    const pta = parse(
        'https://pintia.cn/problem-sets/994805046380707840/exam/problems/994805136889593856',
        `<html><body><h1 class="problem-title">L1-007</h1>
        <h3>Sample Input</h3><pre>-600</pre><h3>Sample Output</h3><pre>fu liu ling ling</pre></body></html>`,
    );
    assert.equal(pta.cph.oj, 'pta');
    assert.equal(pta.cph.contestId, '994805046380707840');
    const ptaChinese = parse(
        'https://pintia.cn/problem-sets/100/exam/problems/200',
        `<html><body><h1>题目</h1><h3>样例输入</h3><pre>1</pre><h3>样例输出</h3><pre>2</pre></body></html>`,
    );
    assert.deepEqual(ptaChinese.tests, [{ input: '1', output: '2' }]);
    const ptaSpa = parse(
        'https://pintia.cn/problem-sets/994805342720868352/exam/problems/type/7?page=1&problemSetProblemId=1697151678120173570',
        `<html><body>
        <div class="text-darkest font-bold text-lg">L2-001 紧急救援</div>
        <div class="generalProblemBody_WIhdN rendered-markdown">
          <p><strong>输入样例：</strong></p>
          <div class="code-block"><pre>5 6 0 2</pre></div>
          <p><strong>输出样例：</strong></p>
          <div class="code-block"><pre>2 4</pre></div>
        </div></body></html>`,
    );
    assert.equal(ptaSpa.name, 'L2-001 紧急救援');
    assert.equal(ptaSpa.cph.problemId, '1697151678120173570');
    assert.deepEqual(ptaSpa.tests, [{ input: '5 6 0 2', output: '2 4' }]);
    const ptaCodeMirrorSamples = parse(
        'https://pintia.cn/problem-sets/994805046380707840/exam/problems/type/7?problemSetProblemId=994805136889593856',
        `<html><body>
        <div class="text-darkest font-bold text-lg">L1-001 Hello World</div>
        <div class="rendered-markdown">
          <h3>输入样例：</h3>
          <div class="cm-editor"><div class="cm-content"><div class="cm-line"><br></div></div></div>
          <h3>输出样例：</h3>
          <div class="cm-editor"><div class="cm-content"><div class="cm-line">Hello World!</div></div></div>
        </div></body></html>`,
    );
    assert.deepEqual(ptaCodeMirrorSamples.tests, [
        { input: '', output: 'Hello World!' },
    ]);
});

test('structured and labeled sample parsers cover Kattis and LeetCode', () => {
    const kattis = parse(
        'https://open.kattis.com/problems/hello',
        `<html><body><h1>Hello</h1><div class="metadata-grid">Time limit 1 second Memory limit 1024 MB</div>
        <table class="sample"><tbody><tr><th>Input</th><th>Output</th></tr>
        <tr><td><pre>hello</pre></td><td><pre>world</pre></td></tr></tbody></table></body></html>`,
    );
    assert.deepEqual(kattis.tests, [{ input: 'hello', output: 'world' }]);
    assert.equal(kattis.cph.oj, 'kattis');

    const leetcode = parse(
        'https://leetcode.com/problems/two-sum/',
        `<html><body><h1>1. Two Sum</h1><pre>
        Input: nums = [2,7,11,15], target = 9
        Output: [0,1]
        Explanation: Because nums[0] + nums[1] == 9.
        </pre></body></html>`,
    );
    assert.equal(leetcode.tests[0].output, '[0,1]');
    assert.equal(leetcode.cph.problemId, 'two-sum');
});

test('current Kattis and SPOJ pages expose exact title, limits and samples', () => {
    const kattis = parse(
        'https://open.kattis.com/problems/different',
        `<html><body><article class="book-page">
          <h1 class="book-page-heading">A Different Problem</h1>
          <div class="problembody"><h2>Input</h2><p>pairs</p>
          <h2>Output</h2><p>differences</p>
          <table class="sample" summary="sample data"><tbody>
            <tr><th>Sample Input 1</th><th>Sample Output 1</th></tr>
            <tr><td><pre>10 12\n1 9</pre></td><td><pre>2\n8</pre></td></tr>
          </tbody></table></div></article>
          <div class="metadata-grid">
            <div class="metadata-cpu-card">CPU Time limit 1 second</div>
            <div class="metadata-memory-card">Memory limit 1024 MB</div>
          </div></body></html>`,
    );
    assert.equal(kattis.name, 'A Different Problem');
    assert.equal(kattis.timeLimit, 1000);
    assert.equal(kattis.memoryLimit, 1024);
    assert.deepEqual(kattis.tests, [{ input: '10 12\n1 9', output: '2\n8' }]);
    assert.equal(kattis.cph.oj, 'kattis');

    const kattisServerHtml = parse(
        'https://open.kattis.com/problems/different',
        `<html><body><h1 class="book-page-heading">A Different Problem</h1>
        <div class="metadata-grid">Time limit 1 second Memory limit 1024 MB</div>
        <table class="sample"><tr><th>Sample Input 1</th><th>Sample Output 1</th></tr>
        <tr><td><pre>10 12</pre></td><td><pre>2</pre></td></tr></table></body></html>`,
    );
    assert.deepEqual(kattisServerHtml.tests, [{ input: '10 12', output: '2' }]);

    const spoj = parse(
        'https://www.spoj.com/problems/TEST/',
        `<html><body><div id="problem-name"><h1>TEST - Life, the Universe, and Everything</h1></div>
        <div id="problem-body"><h3>Input</h3><p>integers</p><h3>Output</h3><p>before 42</p>
        <h3>Example</h3><pre>Input:\n1\n2\n42\nOutput:\n1\n2</pre></div>
        <table><tr><td>Time limit:</td><td>1s</td></tr>
        <tr><td>Memory limit:</td><td>1536MB</td></tr></table></body></html>`,
    );
    assert.equal(spoj.name, 'TEST - Life, the Universe, and Everything');
    assert.equal(spoj.timeLimit, 1000);
    assert.equal(spoj.memoryLimit, 1536);
    assert.deepEqual(spoj.tests, [{ input: '1\n2\n42', output: '1\n2' }]);
    assert.equal(spoj.cph.oj, 'spoj');
});

test('Hydro and Jisuanke rendered statements expose paired samples', () => {
    const hydro = parse(
        'https://hydro.ac/p/H1000',
        `<html><body><h1>A + B Problem</h1><div class="problem-content">
          <p>Time Limit: 1 second Memory Limit: 256 MiB</p>
          <h2>Sample Input</h2><pre>2 3</pre>
          <h2>Sample Output</h2><pre>5</pre>
        </div></body></html>`,
    );
    assert.equal(hydro.cph.oj, 'hydro');
    assert.deepEqual(hydro.tests, [{ input: '2 3', output: '5' }]);

    const hydroCurrent = parse(
        'https://hydro.ac/p/H1000',
        `<html><body><div class="problem-content"><h1 class="section__title">A + B Problem</h1><div class="sample">
        <pre><code class="language-input1">1 2\n</code></pre>
        <pre><code class="language-output1">3\n</code></pre>
        <pre><code class="language-input2">3 4\n</code></pre>
        <pre><code class="language-output2">7\n</code></pre></div></div>
        <script>window.UiContextNew = '{"config":{"timeMax":2000,"memoryMax":512}}';</script>
        </body></html>`,
    );
    assert.equal(hydroCurrent.name, 'A + B Problem');
    assert.equal(hydroCurrent.timeLimit, 2000);
    assert.equal(hydroCurrent.memoryLimit, 512);
    assert.deepEqual(hydroCurrent.tests, [
        { input: '1 2', output: '3' },
        { input: '3 4', output: '7' },
    ]);

    const jisuanke = parse(
        'https://www.jisuanke.com/problem/T1001',
        `<html><body><h1>计算 A+B</h1><div class="problem-description">
          <p>时间限制：1000 ms 内存限制：128 MB</p>
          <h3>样例输入</h3><pre>1 2</pre>
          <h3>样例输出</h3><pre>3</pre>
        </div></body></html>`,
    );
    assert.equal(jisuanke.cph.oj, 'jisuanke');
    assert.deepEqual(jisuanke.tests, [{ input: '1 2', output: '3' }]);
});

test('LOJ and VJudge parsers preserve paired samples and metadata', () => {
    const loj = parse(
        'https://loj.ac/p/1',
        `<html><body><main><div class="_titleSection_ab12">
        <h1 class="_header_ab12"><span>#1. A + B Problem</span>
        <div class="ui dropdown"><span>中文（简体）</span><span>英语</span></div>
        </h1></div>
        <div class="_labels_ab12">1000 ms 256 MiB</div>
        <div class="_sampleInput_ab12"><pre>2 3</pre></div>
        <div class="_sampleOutput_ab12"><pre>5</pre></div>
        <div class="_sampleInput_ab12"><pre>10 20</pre></div>
        <div class="_sampleOutput_ab12"><pre>30</pre></div>
        </main></body></html>`,
    );
    assert.equal(loj.name, '#1. A + B Problem');
    assert.equal(loj.cph.oj, 'libreoj');
    assert.equal(loj.timeLimit, 1000);
    assert.equal(loj.memoryLimit, 256);
    assert.deepEqual(loj.tests, [
        { input: '2 3', output: '5' },
        { input: '10 20', output: '30' },
    ]);

    const vjudge = parse(
        'https://vjudge.net/problem/UVA-100',
        `<html><body><h1 id="problem-title">The 3n + 1 problem</h1>
        <div class="problem-info">Time limit: 3 s Memory limit: 64 MB</div>
        <div class="vjudge_sample"><pre>1 10</pre><pre>1 10 20</pre></div>
        <div class="vjudge_sample"><pre>100 200</pre><pre>100 200 125</pre></div>
        </body></html>`,
    );
    assert.equal(vjudge.cph.oj, 'virtualjudge');
    assert.equal(vjudge.cph.problemId, 'UVA-100');
    assert.deepEqual(vjudge.tests, [
        { input: '1 10', output: '1 10 20' },
        { input: '100 200', output: '100 200 125' },
    ]);
});

test('VJudge API parser keeps its selected statement and every sample row', () => {
    const previousParser = globalThis.DOMParser;
    Object.assign(globalThis, { DOMParser });
    try {
        const detail = {
            title: 'A+B Problem',
            oj: '牛客',
            enabledDescKeys: [101, 102],
            currentDescKey: 102,
            descBriefs: [
                { key: 101, version: 1, lang: 'en', official: true },
                { key: 102, version: 2, lang: 'zh', official: true },
            ],
            properties: [
                { title: 'time_limit', content: '2000 ms' },
                { title: 'mem_limit', content: '20000 kB' },
            ],
        };
        assert.equal(selectVirtualJudgeDescription(detail, 'zh-CN')?.key, 102);
        const task = buildVirtualJudgeTask(
            detail,
            {
                lang: 'zh',
                sections: [
                    {
                        title: '样例',
                        value: {
                            format: 'HTML',
                            content: `<table class="vjudge_sample"><tbody>
                              <tr><td><pre>1 2</pre></td><td><pre>3</pre></td></tr>
                              <tr><td><pre>10 20</pre></td><td><pre>30</pre></td></tr>
                            </tbody></table>`,
                        },
                    },
                ],
            },
            new URL('https://vjudge.net/problem/%E7%89%9B%E5%AE%A2-105597'),
        );
        assert.equal(task.name, 'A+B Problem');
        assert.equal(task.cph.oj, 'virtualjudge');
        assert.equal(task.cph.problemId, '牛客-105597');
        assert.equal(task.cph.parser, 'cph-browser/virtualjudge-api');
        assert.equal(task.timeLimit, 2000);
        assert.equal(task.memoryLimit, 19);
        assert.deepEqual(task.tests, [
            { input: '1 2', output: '3' },
            { input: '10 20', output: '30' },
        ]);
        assert.deepEqual(
            parseVirtualJudgeSamples({
                lang: 'zh',
                sections: [
                    {
                        title: '',
                        value: {
                            format: 'HTML',
                            content: `<h3>样例一</h3>
                              <pre>2 3</pre><pre>5</pre>
                              <h3>说明</h3><p>解释文字</p>`,
                        },
                    },
                ],
            }),
            [{ input: '2 3', output: '5' }],
        );
        assert.deepEqual(
            parseVirtualJudgeSamples({
                sections: [
                    {
                        title: 'Examples',
                        value: {
                            format: 'HTML',
                            content: `<table class="vjudge_sample"><tr>
                              <td>6 7</td><td>13</td>
                            </tr></table>`,
                        },
                    },
                ],
            }),
            [{ input: '6 7', output: '13' }],
        );
    } finally {
        Object.assign(globalThis, { DOMParser: previousParser });
    }
});

test('VJudge parser completes its detail from the current VJudge page', () => {
    const { document } = parseHTML(`<html><body>
      <div id="prob-title"><h2>MoonLight 的运算问题</h2></div>
      <ul id="prob-descs">
        <li data-key="101" data-version="1" data-lang="en"></li>
        <li class="active" data-key="102" data-version="2" data-lang="zh"></li>
      </ul>
      <textarea class="data-json-container">${JSON.stringify({
          properties: [
              { title: 'time_limit', content: '1000 ms' },
              { title: 'mem_limit', content: '262144 kB' },
          ],
      })}</textarea>
    </body></html>`);
    const detail = parseVirtualJudgeDetailDocument(
        document as unknown as Document,
        new URL('https://vjudge.net/problem/%E7%89%9B%E5%AE%A2-105597'),
    );
    assert.equal(detail.title, 'MoonLight 的运算问题');
    assert.equal(detail.oj, '牛客');
    assert.equal(detail.probNum, '105597');
    assert.equal(detail.currentDescKey, '102');
    assert.equal(selectVirtualJudgeDescription(detail, 'zh-CN')?.key, '102');
});

test('Library Checker parser reads every rendered #n sample pair', () => {
    const task = parse(
        'https://judge.yosupo.jp/problem/static_range_sum',
        `<html><head><title>Static Range Sum</title></head><body>
        <div class="MuiContainer-root">
          <h2 class="MuiTypography-h2">Static Range Sum</h2>
          <p>Time Limit: 5 sec</p>
          <h2>Problem Statement</h2><pre>not a sample</pre>
          <h2>Sample</h2>
          <h3>#1</h3><pre><code>5 2
1 2 3 4 5
0 3
2 5</code></pre><pre><code>6
12</code></pre>
          <h3>#2</h3><pre><code>1 1
7
0 1</code></pre><pre><code>7</code></pre>
          <h2>Submit</h2>
        </div></body></html>`,
    );
    assert.equal(task.name, 'Static Range Sum');
    assert.equal(task.group, 'Library Checker');
    assert.equal(task.timeLimit, 5000);
    assert.equal(task.memoryLimit, 1024);
    assert.deepEqual(task.tests, [
        {
            input: '5 2\n1 2 3 4 5\n0 3\n2 5',
            output: '6\n12',
        },
        { input: '1 1\n7\n0 1', output: '7' },
    ]);
    assert.equal(task.cph.oj, 'yosupo');
    assert.equal(task.cph.problemId, 'static_range_sum');
    assert.equal(
        task.cph.canonicalUrl,
        'https://judge.yosupo.jp/problem/static_range_sum',
    );
});

test('HDU parser reads the current OJ 3.0 panel layout and Others limits', () => {
    const task = parse(
        'https://acm.hdu.edu.cn/showproblem.php?pid=1000',
        `<html><head><title>Problem - 1000</title></head><body>
        <h1 style="color:#1A5CC8">A + B Problem</h1>
        <span>Time Limit: 2000/1000 MS (Java/Others)&nbsp;&nbsp;
        Memory Limit: 65536/32768 K (Java/Others)</span>
        <div class="panel_title">Sample Input</div>
        <div class="panel_content"><pre><div>1 1\n</div></pre></div>
        <div class="panel_title">Sample Output</div>
        <div class="panel_content"><pre><div>2\n</div></pre></div>
        </body></html>`,
    );
    assert.equal(task.name, 'A + B Problem');
    assert.equal(task.cph.oj, 'hdu');
    assert.equal(task.cph.problemId, '1000');
    assert.equal(task.timeLimit, 1000);
    assert.equal(task.memoryLimit, 32);
    assert.deepEqual(task.tests, [{ input: '1 1', output: '2' }]);
});

test('CodeChef current problem API preserves structured sample cases and metadata', () => {
    const task = buildCodeChefTask(
        {
            status: 'success',
            problem_code: 'FLOW001',
            problem_name: 'Add Two Numbers',
            max_timelimit: 1,
            problemComponents: {
                sampleTestCases: [
                    { input: '3\n1 2', output: '3', isDeleted: false },
                    { input: '10 20', output: '30', isDeleted: false },
                    { input: 'old', output: 'old', isDeleted: true },
                ],
            },
        },
        new URL('https://www.codechef.com/problems/FLOW001'),
    );
    assert.equal(task.name, 'FLOW001 - Add Two Numbers');
    assert.equal(task.group, 'CodeChef');
    assert.equal(task.timeLimit, 1000);
    assert.equal(task.memoryLimit, 1536);
    assert.equal(task.cph.oj, 'codechef');
    assert.equal(task.cph.parser, 'cph-browser/codechef-api');
    assert.deepEqual(task.tests, [
        { input: '3\n1 2', output: '3' },
        { input: '10 20', output: '30' },
    ]);
    const courseTask = buildCodeChefTask(
        {
            status: 'success',
            problem_code: 'MISSP',
            problem_name: 'Chef and Dolls',
            max_timelimit: '1',
            problemComponents: {
                sampleTestCases: [
                    { input: '1\n3\n1\n2\n1', output: '2' },
                    { input: '1\n5\n1\n1\n2\n2\n3', output: '3' },
                ],
            },
        },
        new URL(
            'https://www.codechef.com/practice/course/arrays-strings-sorting/INTARR01/problems/MISSP',
        ),
    );
    assert.equal(courseTask.group, 'INTARR01');
    assert.equal(courseTask.cph.problemId, 'MISSP');
    assert.equal(courseTask.tests.length, 2);
});

test('limit parsers select upper bounds and understand domestic units', () => {
    assert.equal(parseTimeLimit('500ms ~ 3.00s'), 3000);
    assert.equal(parseTimeLimit('时间限制：1500 毫秒'), 1500);
    assert.equal(parseMemoryLimit('128 MB / 1 GiB'), 1024);
    assert.equal(parseMemoryLimit('65536 KB'), 64);
});

test('unsupported pages have no parser and parsed tasks require samples', () => {
    assert.equal(
        parserForUrl(new URL('https://example.com/problem/1')),
        undefined,
    );
    assert.throws(
        () =>
            parse(
                'https://atcoder.jp/contests/abc350/tasks/abc350_a',
                '<html><body><h1>Title only</h1></body></html>',
            ),
        /parser_outdated/,
    );
});

test('QOJ PDF statement URL detection prefers the problem PDF over editorial links', () => {
    const document = parseHTML(`
      <main>
        <a href="/download.php?id=77&type=editorial">Editorial PDF</a>
        <object type="application/pdf" data="/download.php?id=88&type=statement"></object>
      </main>
    `).document as unknown as Document;
    assert.equal(
        findPdfStatementUrl(
            document,
            new URL('https://qoj.ac/contest/3768/problem/18320'),
        ),
        'https://qoj.ac/download.php?id=88&type=statement',
    );
});

test('QOJ PDF fallback selects the statement download instead of the Statement navigation tab', () => {
    // Link structure observed on contest 4616 problem 23658 after login.
    const page = new URL('https://qoj.ac/contest/4616/problem/23658/statement/zh_cn');
    const document = parseHTML(`<main>
        <a href="#tab-statement">Statement</a>
        <a href="/contest/4616/problem/23658/statement/default">Default</a>
        <a href="/contest/4616/problem/23658/statement/en">English</a>
        <a href="/contest/4616/problem/23658/statement/zh_cn">简体中文</a>
        <a href="/download.php?type=problem&amp;id=23658&amp;contest_id=4616">Attachments</a>
        <iframe src="/download.php?type=statement&amp;id=23658&amp;ver=zh_cn&amp;contest_id=4616"></iframe>
        <a href="//qoj.ac/contest/4616/problem/23658/statement/zh_cn?locale=en">English</a>
    </main>`).document as unknown as Document;
    assert.equal(findPdfStatementUrl(document, page),
        'https://qoj.ac/download.php?type=statement&id=23658&ver=zh_cn&contest_id=4616');
});

test('QOJ navigation and problem attachments alone do not trigger PDF fallback', () => {
    const page = new URL('https://qoj.ac/contest/4616/problem/23658/statement/zh_cn');
    for (const html of [
        '<a href="#tab-statement">Statement</a>',
        '<a href="/contest/4616/problem/23658/statement/en">English Statement</a>',
        '<a href="//qoj.ac/contest/4616/problem/23658/statement/zh_cn?locale=en">Statement</a>',
        '<a href="/problem/23658">Problem</a>',
        '<a href="/download.php?type=problem&amp;id=23658&amp;contest_id=4616">Attachments</a>',
    ]) {
        const document = parseHTML(html).document as unknown as Document;
        assert.equal(findPdfStatementUrl(document, page), undefined, html);
    }
});

test('CF PDF fallback retains problem identity on a shared attachments page', () => {
    const page = new URL('https://codeforces.com/gym/104354/attachments');
    const source = parserPageUrl(page, 'https://codeforces.com/gym/104354/problem/B');
    const document = parseHTML(`<title>Attachments - Codeforces</title><main>
        <a href="/gym/104354/attachments/download/2/editorial.pdf">Tutorial</a>
        <a href="https://example.com/statements.pdf">Statements</a>
        <a href="/gym/104354/attachments/download/1/statements.pdf">Statements (zh)</a>
    </main>`).document as unknown as Document;
    assert.equal(findPdfStatementUrl(document, source), 'https://codeforces.com/gym/104354/attachments/download/1/statements.pdf');
    const task = parseCurrentTaskWithOptions(document, source, { allowEmptyTests: true });
    assert.equal(task.cph.problemId, '104354B');
    assert.equal(task.cph.index, 'B');
    assert.deepEqual(task.tests, []);
    assert.throws(() => parseCurrentTask(document, source), /parser_outdated/);
    assert.equal(parserPageUrl(page, 'https://codeforces.com/gym/104355/problem/A'), page);
    assert.equal(parserPageUrl(page, 'https://example.com/gym/104354/problem/A'), page);
});

test('PDF downloads stay on the source OJ and CF mirrors share the worker', () => {
    const page = new URL('https://codeforces.net/gym/104354/problem/B');
    assert.equal(allowedPdfStatementUrl(new URL('https://codeforces.com/statements.pdf'), page), true);
    for (const url of ['http://codeforces.com/statements.pdf', 'https://codeforces.com.evil.test/a.pdf', 'https://qoj.ac/a.pdf'])
        assert.equal(allowedPdfStatementUrl(new URL(url), page), false);
    assert.equal(allowedPdfStatementUrl(new URL('https://qoj.ac/download.php?id=1'), new URL('https://qoj.ac/problem/1')), true);
});

test('CF PDF samples handle wide whitespace, footers and individual contest sections', () => {
    const span = (text: string, x: number, y: number, width = 60, page = 1) =>
        ({ page, text, x, y, width, height: 10 });
    const spans = [span('Problem A. First', 20, 780, 170),
        span('standard input', 100, 700, 80), span(' ', 180, 700, 140),
        span('standard output', 320, 700, 90), span('1 2', 20, 680), span('3', 260, 680),
        span('第 1 页，共 2 页', 240, 28, 130),
        span('Problem B. Second', 20, 780, 180, 2),
        span('样例', 20, 700, 30, 2), span('standard input', 200, 680, 90, 2),
        span('4 5', 20, 660, 60, 2), span('standard output', 200, 630, 100, 2),
        span('9', 20, 610, 60, 2), span('样例说明', 20, 580, 80, 2),
        span('Must not be imported', 20, 560, 150, 2)];
    assert.deepEqual(parsePdfSampleLayout(spans, { problemIndex: 'A' }), [{ input: '1 2', output: '3' }]);
    assert.deepEqual(parsePdfSampleLayout(spans, { problemIndex: 'B' }), [{ input: '4 5', output: '9' }]);
    assert.throws(() => parsePdfSampleLayout(spans, { problemIndex: 'C' }), /未找到题目 C/);
});

test('PDF samples exclude the ICPC contest footer and its aligned page number', () => {
    const span = (text: string, x: number, y: number, width: number) =>
        ({ page: 2, text, x, y, width, height: 10 });
    assert.deepEqual(parsePdfSampleLayout([
        span('Sample Input 4', 49, 66, 80), span('Sample Output 4', 295, 66, 90),
        span('1 2', 55, 44, 17), span('18', 303, 44, 11),
        span('The ICPC Regional Contest Problem H: Example', 49, 23.5, 356),
        span('18', 534, 23.5, 11),
    ]), [{ input: '1 2', output: '18' }]);
});

test('PDF samples skip explanations and diagrams between numbered sample tables', () => {
    const span = (text: string, x: number, y: number, width = 70) =>
        ({ page: 2, text, x, y, width, height: 10 });
    assert.deepEqual(parsePdfSampleLayout([
        span('Sample Input 1', 47, 750), span('Sample Output 1', 293, 750),
        span('4 3 4', 54, 730), span('48', 300, 730),
        span('2 3 3 2', 54, 716),
        span('Explanation of Sample 1: Below is the illustration', 47, 690, 244),
        span('Station 1', 180, 630), span('Station 2', 330, 630),
        span('Service 1', 70, 585),
        span('Sample Input 2', 47, 540), span('Sample Output 2', 293, 540),
        span('7 3 5', 54, 520), span('80', 300, 520),
    ]), [
        { input: '4 3 4\n2 3 3 2', output: '48' },
        { input: '7 3 5', output: '80' },
    ]);
});

test('ruled PDF samples use cell boundaries and preserve heading-like data', () => {
    const span = (text: string, x: number, y: number, width = 75) =>
        ({ page: 12, text, x, y, width, height: 11 });
    // The ICPC sample tables use a top rule just below the title and
    // vertical strokes whose ends stop at the inside edge of that rule.
    const horizontal = [741.81, 668.75, 632].map((position) =>
        ({ position, from: 46.96, to: 538.37 }),
    );
    const vertical = [47.16, 292.67, 538.17].map((position) =>
        ({ position, from: 632.2, to: 741.61 }),
    );
    const rules = new Map([[12, { horizontal, vertical }]]);
    const spans = [
        span('Problem E', 250, 790),
        span('The phrase Sample Input is an allowed string.', 47, 778, 210),
        span('The phrase Sample Output can also appear.', 293, 778, 200),
        span('Sample Input 1', 46.96, 748.25),
        span('Sample Output 1', 291.31, 748.25, 87),
        span('sample', 54, 729),
        span('Sample Input', 54, 714), span('Sample Output', 300, 714),
        span('Problem F', 54, 699),
        span('input tail', 209, 680, 40),
        span('Output', 54, 650),
        span('An unlabelled explanation outside the border.', 47, 610, 200),
        span('Station 1', 300, 555),
        span('Sample Input 2', 47, 500), span('Sample Output 2', 293, 500),
        span('later', 54, 480), span('correct', 300, 480),
        span('Problem F', 250, 400),
    ];
    assert.deepEqual(parsePdfSampleLayout(spans, { problemIndex: 'E' }, rules), [
        { input: 'sample\nSample Input\nProblem F\ninput tail', output: 'Sample Output' },
        { input: 'Output', output: '' },
        { input: 'later', output: 'correct' },
    ]);
});

test('PDF statement parser pairs sequential English and Chinese samples', () => {
    assert.deepEqual(
        parsePdfSampleText(`
Problem
...
Sample Input 1
1 2
hello world
Sample Output 1
3
Sample Input 2
4 5
Sample Output 2
9
Explanation
...`),
        [
            { input: '1 2\nhello world', output: '3' },
            { input: '4 5', output: '9' },
        ],
    );
    assert.deepEqual(parsePdfSampleText('样例输入\n2 3\n样例输出\n5'), [
        { input: '2 3', output: '5' },
    ]);
    assert.deepEqual(parsePdfSampleText('样例输入 1\n2 3\n样例输出 1\n5\n样例 1 说明：计算两数之和。\n样例输入 2\n1 8\n样例输出 2\n9'), [
        { input: '2 3', output: '5' },
        { input: '1 8', output: '9' },
    ]);
});

test('PDF statement parser understands side-by-side sample boxes', () => {
    const span = (
        text: string,
        x: number,
        y: number,
        width = 60,
        height = 12,
    ) => ({ page: 1, text, x, y, width, height });
    assert.deepEqual(
        parsePdfSampleLayout([
            span('Sample Input', 20, 700, 80),
            span('Sample Output', 260, 700, 90),
            span('1 2', 20, 680),
            span('3', 260, 680),
            span('hello', 20, 660),
            span('world', 260, 660),
            span('Explanation', 20, 620, 90),
        ]),
        [{ input: '1 2\nhello', output: '3\nworld' }],
    );
    assert.deepEqual(
        parsePdfSampleLayout([
            span('样', 20, 700, 10),
            span('例', 30, 700, 10),
            span('输', 40, 700, 10),
            span('入', 50, 700, 10),
            span('样', 260, 700, 10),
            span('例', 270, 700, 10),
            span('输', 280, 700, 10),
            span('出', 290, 700, 10),
            span('1', 20, 680, 10),
            span('0', 30, 680, 10),
            span('2', 260, 680, 10),
            span('0', 270, 680, 10),
            span('说明', 20, 640, 30),
        ]),
        [{ input: '10', output: '20' }],
    );
    assert.deepEqual(
        parsePdfSampleLayout([
            span('standard input', 20, 700, 90),
            span('standard output', 260, 700, 100),
            span('abc', 20, 680),
            span('YES', 260, 680),
            span('Explanation', 20, 640, 90),
        ]),
        [{ input: 'abc', output: 'YES' }],
    );
    assert.deepEqual(
        parsePdfSampleLayout([
            span('Input', 20, 700, 50, 10),
            span('Output', 260, 700, 60, 10),
            span('1', 20, 680, 10, 10),
            span('one', 260, 680, 30, 10),
            span('2', 20, 650, 10, 10),
            span('two', 260, 650, 30, 10),
            span('3', 20, 620, 10, 10),
            span('three', 260, 620, 40, 10),
            span('Explanation', 20, 580, 90, 10),
        ]),
        [
            { input: '1', output: 'one' },
            { input: '2', output: 'two' },
            { input: '3', output: 'three' },
        ],
    );
});
