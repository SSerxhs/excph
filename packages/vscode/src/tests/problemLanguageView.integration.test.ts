import { spawnSync } from 'child_process';
import path from 'path';

const setup = String.raw`
const assert = require('assert/strict');
const { parseHTML } = require(require.resolve('linkedom', {
  paths: [require('path').resolve('../chrome')],
}));
const { window, document } = parseHTML('<html><body><div id="app"></div></body></html>');
global.window = window;
global.document = document;
global.Event = window.Event;
window.requestAnimationFrame = fn => setTimeout(() => fn(0), 0);
window.cancelAnimationFrame = id => clearTimeout(id);
Object.defineProperty(global, 'navigator', {
  configurable: true,
  value: { userAgent: 'offline', clipboard: { writeText: async () => {} } },
});
window.console = { log() {}, error() {}, warn() {}, info() {}, debug() {} };
window.translations = {};
window.getComputedStyle = () => ({
  boxSizing: 'border-box', width: '200px', lineHeight: '20px',
  paddingTop: '0', paddingBottom: '0', paddingLeft: '0', paddingRight: '0',
  borderTopWidth: '0', borderBottomWidth: '0', getPropertyValue: () => '',
});
window.fetch = async () => ({ json: async () => ({}) });
window.HTMLElement.prototype.scrollIntoView = () => {};
const sent = [];
global.vscodeApi = {
  getState: () => ({}),
  setState() {},
  // Capture the serialized request as the host would receive it.
  postMessage: message => sent.push(JSON.parse(JSON.stringify(message))),
};
const wait = () => new Promise(resolve => setTimeout(resolve, 30));
const post = async data => {
  const event = new window.Event('message');
  event.data = data;
  window.dispatchEvent(event);
  await wait();
};
const props = node => {
  assert.ok(node, 'expected a mounted control');
  return node[Object.keys(node).find(key => key.startsWith('__reactProps$'))];
};
const languageButton = () => document.querySelector('.switch-problem-language');
const languageRequests = () => sent.filter(message => message.command === 'switch-problem-language');
const select = async id => {
  props(document.querySelector('#testcase-tab-' + id)).onClick();
  await wait();
};
const edit = async (selector, value) => {
  props(document.querySelector(selector)).onChange({ target: { value } });
  await wait();
};
const switchLanguage = () => {
  const before = sent.length;
  props(languageButton()).onClick();
  const messages = sent.slice(before);
  assert.equal(messages.length, 1, 'switching sends only its own request');
  assert.equal(messages[0].command, 'switch-problem-language');
  return messages[0];
};
const problem = (srcPath, name, tests) => ({
  srcPath, name, tests, url: '', group: 'language fixtures', interactive: false,
  memoryLimit: 256, timeLimit: 1000,
});
async function main() {
  require('./out/webview/frontend/App.js');
  await wait();
`;

const finish = String.raw`
}
main().then(() => process.exit(0), error => {
  process.stderr.write(error.stack);
  process.exit(1);
});
`;

function verifyMountedView(scenario: string) {
    const result = spawnSync(process.execPath, ['-e', setup + scenario + finish], {
        cwd: path.resolve(__dirname, '..', '..'),
        encoding: 'utf8',
        timeout: 10000,
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
}

test('language switching uses the current problem and latest edited, added and deleted samples', () => {
    verifyMountedView(String.raw`
  assert.equal(languageButton(), null, 'no language action without an associated problem');
  const previous = problem('C:/fixture/previous.cpp', 'previous', [
    { id: 1, input: 'previous input', output: 'previous expected' },
  ]);
  await post({ command: 'new-problem', problem: previous });
  assert.equal(languageButton().textContent, '切换语言');
  assert.equal(languageButton().getAttribute('title'), '切换本题语言');
  assert.equal(languageButton().hasAttribute('disabled'), false);
  assert.equal(switchLanguage().problem.srcPath, previous.srcPath);

  const untouched = {
    id: 22, input: 'untouched input', output: 'untouched expected',
    sampleGroups: {
      input: { text: 'untouched input', groups: [1] },
      output: { text: 'untouched expected', groups: [1] },
    },
  };
  const current = {
    ...problem('C:/fixture/current.py', 'current', [
      { id: 11, input: 'original input', output: 'original expected' },
      untouched,
      { id: 33, input: 'deleted input', output: 'deleted expected' },
    ]),
    importRevision: 'current-revision', localTimeLimitMs: 750,
  };
  await post({ command: 'new-problem', problem: current });
  await select(11);
  await edit('.input-textarea', 'edited input\n');
  await edit('.expected-textarea', 'edited expected\n');
  await select(33);
  props(document.querySelector('.delete-testcase')).onClick();
  await wait();
  props(document.querySelector('.testcase-add')).onClick();
  await wait();
  const addedId = Number(document.querySelector('[role="tab"][aria-selected="true"]').id.replace('testcase-tab-', ''));
  await edit('.input-textarea', 'added input');
  await edit('.expected-textarea', 'added expected');

  // Click before React renders the final edit: the draft must already be current.
  props(document.querySelector('.input-textarea')).onChange({ target: { value: 'latest unsaved input' } });
  const request = switchLanguage();
  assert.equal(request.problem.srcPath, current.srcPath);
  assert.equal(request.problem.name, current.name);
  assert.equal(request.problem.importRevision, 'current-revision');
  assert.equal(request.problem.localTimeLimitMs, 750);
  assert.deepEqual(request.problem.tests.map(({ id, input, output }) => ({ id, input, output })), [
    { id: 11, input: 'edited input\n', output: 'edited expected\n' },
    { id: 22, input: untouched.input, output: untouched.output },
    { id: addedId, input: 'latest unsaved input', output: 'added expected' },
  ]);
  assert.deepEqual(request.problem.tests[1].sampleGroups, untouched.sampleGroups);
  assert.deepEqual(current.tests.map(test => test.id), [11, 22, 33], 'the received snapshot remains unchanged');
  assert.equal(current.tests[0].input, 'original input');
  await post({ command: 'new-problem', problem: undefined });
  assert.equal(languageButton(), null);
`);
}, 15000);

test('language switching keeps file testcase paths and empty bodies without requesting file data', () => {
    verifyMountedView(String.raw`
  const file = problem('C:/fixture/file.cpp', 'file', [
    {
      id: 1, storage: 'file', input: 'stale input '.repeat(10000), output: 'stale output '.repeat(10000),
      inputFile: 'fixture-data/missing.in', outputFile: 'fixture-data/missing.out',
    },
    {
      id: 2, input: 'legacy input', output: 'legacy output',
      inputFile: 'fixture-data/legacy.in', outputFile: 'fixture-data/legacy.out',
    },
  ]);
  const fetches = [];
  window.fetch = async resource => {
    fetches.push(resource);
    throw new Error('file testcase data must remain in the host');
  };
  await post({ command: 'new-problem', problem: file });
  assert.equal(document.querySelector('.input-textarea').value, file.tests[0].inputFile);
  assert.equal(document.querySelector('.expected-textarea').value, file.tests[0].outputFile);
  assert.equal(props(document.querySelector('.input-textarea')).readOnly, true);
  const request = switchLanguage();
  assert.equal(request.problem.srcPath, file.srcPath);
  assert.deepEqual(request.problem.tests, file.tests.map(test => ({
    id: test.id, storage: 'file', input: '', output: '',
    inputFile: test.inputFile, outputFile: test.outputFile,
  })));
  assert.equal(JSON.stringify(request).includes('stale input'), false);
  assert.ok(JSON.stringify(request).length < 1500, 'file requests contain paths rather than data');
  assert.deepEqual(fetches, []);
  assert.equal(sent.some(message => message.command === 'open-file'), false);
`);
}, 15000);

test('language switching is disabled and guarded during startup and every active run phase', () => {
    verifyMountedView(String.raw`
  const current = problem('C:/fixture/busy.cpp', 'busy', [{ id: 1, input: 'input', output: 'expected' }]);
  await post({ command: 'new-problem', problem: current });
  const idleClick = props(languageButton()).onClick;
  props(document.querySelector('.main-btn')).onClick();
  // The handler also guards the interval before the disabled state is rendered.
  idleClick();
  assert.equal(languageRequests().length, 0);
  await wait();
  assert.equal(languageButton().hasAttribute('disabled'), true);
  props(languageButton()).onClick();
  assert.equal(languageRequests().length, 0);
  await post({ command: 'local-run-state', state: { phase: 'idle' } });
  assert.equal(languageButton().hasAttribute('disabled'), false);

  for (const phase of ['compiling', 'running', 'checking', 'cancelling']) {
    await post({ command: 'local-run-state', state: {
      phase, runId: 'active-run', srcPath: current.srcPath, caseId: 1,
    } });
    assert.equal(languageButton().hasAttribute('disabled'), true, phase);
    const count = languageRequests().length;
    props(languageButton()).onClick();
    assert.equal(languageRequests().length, count, phase + ' must guard direct handler invocation');
  }
  // A background run also prevents changing the currently displayed problem.
  await post({ command: 'local-run-state', state: {
    phase: 'running', runId: 'background-run', srcPath: 'C:/fixture/background.cpp', caseId: 1,
  } });
  assert.equal(languageButton().hasAttribute('disabled'), true);
  props(languageButton()).onClick();
  assert.equal(languageRequests().length, 0);
  await post({ command: 'local-run-state', state: { phase: 'idle' } });
  assert.equal(languageButton().hasAttribute('disabled'), false);
  assert.equal(switchLanguage().problem.srcPath, current.srcPath);
  assert.equal(languageRequests().length, 1);
`);
}, 15000);
