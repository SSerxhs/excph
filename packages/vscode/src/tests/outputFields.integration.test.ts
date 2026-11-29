import { spawnSync } from 'child_process';
import path from 'path';

test('actual React fields keep the original UI while switching output layout', () => {
    const script = String.raw`
const assert = require('assert/strict');
const { parseHTML } = require(require.resolve('linkedom', { paths: [require('path').resolve('../chrome')] }));
const { window, document } = parseHTML('<html><body><div id="app"></div></body></html>');
global.window = window; global.document = document;
global.Event = window.Event;
window.requestAnimationFrame = fn => setTimeout(() => fn(0), 0);
window.cancelAnimationFrame = id => clearTimeout(id);
Object.defineProperty(global, 'navigator', { configurable: true, value: { userAgent: 'offline' } });
window.console = { log() {}, error() {}, warn() {}, info() {}, debug() {} };
window.translations = {};
window.getComputedStyle = () => ({ boxSizing: 'border-box', width: '200px', paddingTop: '0', paddingBottom: '0', borderTopWidth: '0', borderBottomWidth: '0', getPropertyValue: () => '' });
window.fetch = async () => ({ json: async () => ({}) });
window.HTMLElement.prototype.scrollIntoView = () => {};
const sent = [];
global.vscodeApi = { getState: () => ({}), setState() {}, postMessage: (message) => sent.push(message) };
const wait = () => new Promise(resolve => setTimeout(resolve, 30));
const post = async data => { const event = new window.Event('message'); event.data = data; window.dispatchEvent(event); await wait(); };
const props = node => node[Object.keys(node).find(key => key.startsWith('__reactProps$'))];
async function run() {
  require('./out/webview/frontend/App.js');
  await wait();
  const problem = { name: 'fixture', url: '', group: '', srcPath: 'C:\\offline\\main.cpp', interactive: false, memoryLimit: 256, timeLimit: 1000, tests: [{id: 1, input: 'old', output: '1 2'}] };
  await post({ command: 'new-problem', problem });
  await post({ command: 'local-run-state', state: { phase: 'running', runId: 'r', srcPath: problem.srcPath, caseId: 1 } });
  await post({ command: 'run-single-result', runId: 'r', problem, result: { id:1, code:0, signal:null, stdout:'1  3', stderr:'', pass:false, runtimeError:false, time:1, timeOut:false, checkerId:'wcmp', expectedOutput:'1 2' } });
  await post({ command:'local-run-state', state:{ phase:'idle' } });
  assert.ok(document.querySelector('.output-fields.sideBySide'));
  assert.equal(document.querySelector('.output-view-toolbar'), null);
  assert.equal(document.querySelectorAll('mark').length, 0);
  const expectedField = document.querySelector('.expected-textarea');
  const actual = document.querySelector('.received-textarea');
  assert.equal(expectedField.value, '1 2');
  assert.equal(actual.value, '1  3');
  assert.equal(actual.parentNode.querySelector('pre'), null);
  assert.equal(document.querySelector('.expectedoutput').textContent, 'set');
  // Local timeout follows settings, persists an override and falls back when cleared.
  await post({command:'output-view-settings', settings:{outputLayout:'sideBySide',defaultTimeLimitMs:4500}});
  assert.equal(document.querySelector('[aria-label="本地时限"]').value,'4.5');
  props(document.querySelector('[aria-label="本地时限"]')).onChange({target:{value:'0.75'}});await wait();
  props(document.querySelector('[aria-label="本地时限"]')).onBlur();await wait();
  assert.equal(sent.filter(m=>m.command==='save').pop().problem.localTimeLimitMs,750);
  await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',defaultTimeLimitMs:6000}});
  assert.equal(document.querySelector('[aria-label="本地时限"]').value,'0.75');
  props(document.querySelector('[aria-label="本地时限"]')).onChange({target:{value:''}});await wait();
  props(document.querySelector('[aria-label="本地时限"]')).onBlur();await wait();
  assert.equal(document.querySelector('[aria-label="本地时限"]').value,'6');
  assert.equal(sent.filter(m=>m.command==='save').pop().problem.localTimeLimitMs,undefined);
  await post({command:'output-view-settings', settings:{ outputLayout:'stacked' }});
  assert.ok(document.querySelector('.output-fields.stacked'));
  await post({command:'output-view-settings', settings:{ outputLayout:'sideBySide' }});
  assert.ok(document.querySelector('.output-fields.sideBySide'));
  assert.equal(document.querySelectorAll('mark').length, 0);
  await post({command:'new-problem', problem:{...problem, tests:[{id:1, input:'new input', output:'new expected'}]}});
  assert.equal(document.querySelector('.input-textarea').value, 'new input');
  assert.equal(document.querySelector('.expected-textarea').value, 'new expected');
  props(document.querySelector('.expected-textarea')).onChange({target:{value:'edited expected'}});
  await wait();
  // A completed run releases the startup guard immediately.
  assert.equal(props(document.querySelector('.main-btn')).disabled, false);
  props(document.querySelector('.main-btn')).onClick();
  const request = sent.filter(m => m.command === 'run-all-and-save').pop();
  assert.equal(request.problem.tests[0].output, 'edited expected');
  assert.equal(document.querySelector('.expected-textarea').value, request.problem.tests[0].output);

  // Only the selected testcase mounts; edits and results stay attached to its ID.
  const multiple = {...problem, tests:[
    {id:1, input:'one', output:'1'}, {id:2, input:'two', output:'2'},
    {id:3, input:'three', output:'3'}]};
  await post({command:'new-problem', problem:multiple});
  assert.equal(document.querySelectorAll('.case').length, 1);
  assert.equal(document.querySelectorAll('[role="tab"]').length, 3);
  props(document.querySelector('#testcase-tab-2')).onClick(); await wait();
  assert.equal(document.querySelector('.input-textarea').value, 'two');
  const state = {phase:'running', runId:'multi', srcPath:problem.srcPath, caseId:1};
  const result = {id:1, code:0, signal:null, stdout:'1', stderr:'', pass:true, time:1, timeOut:false};
  await post({command:'local-run-state', state});
  await post({command:'run-single-result', runId:'multi', problem:multiple, result});
  await post({command:'local-run-state', state:{phase:'idle'}});
  assert.equal(document.querySelector('#testcase-tab-1').getAttribute('data-verdict'), 'AC');
  assert.equal(document.querySelector('#testcase-tab-1').getAttribute('aria-selected'), 'true');
  props(document.querySelector('#testcase-tab-2')).onClick(); await wait();
  props(document.querySelector('.input-textarea')).onChange({target:{value:'edited two'}}); await wait();
  assert.equal(document.querySelector('#testcase-tab-2').getAttribute('data-verdict'), 'UNTESTED');
  props(document.querySelector('#testcase-tab-1')).onClick(); await wait();
  assert.equal(document.querySelector('.received-textarea').value, '1'); // AC stays expanded.
  props(document.querySelector('#testcase-tab-2')).onClick(); await wait();
  assert.equal(document.querySelector('.input-textarea').value, 'edited two');
  await post({command:'source-changed', srcPath:'other.cpp'});
  assert.equal(document.querySelector('#testcase-tab-1').getAttribute('data-verdict'), 'AC');
  await post({command:'source-changed', srcPath:problem.srcPath});
  assert.equal(document.querySelector('#testcase-tab-1').getAttribute('data-verdict'), 'AC');
  assert.equal(document.querySelector('.code-modified-note').textContent, '代码已修改');
  assert.ok(document.querySelector('.pass-rate').textContent.startsWith('1 / 3'));
  await post({command:'local-run-state', state:{...state, runId:'edited-during-run'}});
  await post({command:'source-changed', srcPath:problem.srcPath});
  await post({command:'run-single-result', runId:'edited-during-run', problem:multiple, result});
  await post({command:'local-run-state', state:{phase:'idle'}});
  assert.equal(document.querySelector('#testcase-tab-1').getAttribute('data-verdict'), 'AC');
  assert.ok(document.querySelector('.code-modified-note'));
  await post({command:'local-run-state', state:{...state, runId:'fresh'}});
  await post({command:'run-single-result', runId:'fresh', problem:multiple, result});
  await post({command:'local-run-state', state:{phase:'idle'}});
  assert.equal(document.querySelector('#testcase-tab-1').getAttribute('data-verdict'), 'AC');
  // Reorder by dragging a selector; retain the selected testcase and its draft.
  props(document.querySelector('#testcase-tab-2')).onClick(); await wait();
  const navigation = document.querySelector('.testcase-navigator');
  navigation.getBoundingClientRect = () => ({left:0,top:0,width:126,height:30});
  for (const button of navigation.querySelectorAll('[role=tab]')) {
    button.getBoundingClientRect = () => ({
      left:[...navigation.querySelectorAll('[role=tab]')].indexOf(button)*42,
      top:0,width:42,height:30,
    });
  }
  const transfer = {effectAllowed:'',dropEffect:'',setData(){},getData:()=> '3'};
  const dragToMiddle = async () => {
    props(document.querySelector('#testcase-tab-3')).onDragStart({preventDefault(){},dataTransfer:transfer}); await wait();
    props(navigation).onDragOver({preventDefault(){},clientX:63,clientY:15,currentTarget:navigation,dataTransfer:transfer}); await wait();
  };
  // Let the preceding draft's 500ms autosave settle before observing drag saves.
  await new Promise(resolve => setTimeout(resolve, 600));
  const sentBeforePreview=sent.length;
  await dragToMiddle();
  assert.deepEqual([...navigation.querySelectorAll('[role=tab]')].map(el=>el.id),
    ['testcase-tab-1','testcase-tab-2','testcase-tab-3']);
  assert.equal(document.querySelector('#testcase-tab-2 .testcase-number').textContent, '3');
  assert.equal(document.querySelector('#testcase-tab-3 .testcase-number').textContent, '2');
  assert.equal(document.querySelector('#testcase-tab-2').style.transform, 'translate(42px, 0px)');
  assert.equal(document.querySelector('.input-textarea').value, 'edited two');
  // Cancelling restores both labels and positions without a saved reorder.
  props(document.querySelector('#testcase-tab-3')).onDragEnd(); await wait();
  assert.equal(document.querySelector('#testcase-tab-2 .testcase-number').textContent, '2');
  assert.equal(navigation.hasAttribute('data-drag-preview'), false);
  assert.equal(sent.length,sentBeforePreview);
  await dragToMiddle();
  props(navigation).onDrop({preventDefault(){},dataTransfer:transfer}); await wait();
  assert.deepEqual(Array.from(document.querySelectorAll('[role="tab"]')).map(el=>el.id),
    ['testcase-tab-1','testcase-tab-3','testcase-tab-2']);
  assert.equal(document.querySelector('.input-textarea').value, 'edited two');
  props(document.querySelector('.delete-testcase')).onClick(); await wait();
  assert.equal(document.querySelector('#testcase-tab-3').getAttribute('aria-selected'), 'true');
  props(document.querySelector('.testcase-add')).onClick(); await wait();
  assert.equal(document.querySelectorAll('.case').length, 1);
  assert.equal(document.querySelector('.input-textarea').value, '');
  assert.equal(document.querySelectorAll('[role="tab"]')[2].getAttribute('aria-selected'), 'true');

  // Follow active testcases until the first failure, then retain that case.
  const following = {...multiple, srcPath:'C:/offline/follow.cpp'};
  await post({command:'new-problem', problem:following});
  const judge = async (runId, id, change = {}, displayedId = id) => {
    await post({command:'local-run-state', state:{phase:'running',runId,srcPath:following.srcPath,caseId:id}});
    assert.equal(document.querySelector('[aria-selected=true]').id, 'testcase-tab-'+displayedId);
    await post({command:'run-single-result',runId,problem:following,
      result:{...result,id,stdout:String(id),...change}});
  };
  await judge('tle-batch',1);
  await judge('tle-batch',2,{pass:false,timeOut:true,code:null,signal:'SIGTERM'});
  await judge('tle-batch',3,{pass:false},2);
  await post({command:'local-run-state', state:{phase:'idle'}});
  assert.equal(document.querySelector('#testcase-tab-3').getAttribute('data-verdict'),'WA');
  assert.equal(document.querySelector('[aria-selected=true]').id, 'testcase-tab-2');
  assert.equal(document.querySelector('.case').getAttribute('data-verdict'), 'TLE');
  assert.equal(document.querySelector('.testcase-stale-label'), null);
  assert.equal(document.querySelector('.testcase-stale-note'), null);
  for (const id of [1,2,3]) await judge('all-pass',id);
  await post({command:'local-run-state', state:{phase:'idle'}});
  assert.equal(document.querySelector('[aria-selected=true]').id, 'testcase-tab-3');
  await judge('single',1);
  await post({command:'local-run-state', state:{phase:'idle'}});
  assert.equal(document.querySelector('[aria-selected=true]').id, 'testcase-tab-1');
  // Ignore stale results from an older run, including a different source path.
  await post({command:'local-run-state', state:{phase:'running',runId:'current',srcPath:following.srcPath,caseId:3}});
  await post({command:'run-single-result',runId:'old',problem:following,result:{...result,id:2,pass:false}});
  await post({command:'run-single-result',runId:'current',problem:multiple,result:{...result,id:2,pass:false}});
  await judge('current',3);
  await post({command:'local-run-state', state:{phase:'idle'}});
  assert.equal(document.querySelector('[aria-selected=true]').id, 'testcase-tab-3');
  // Reused fields must route edits to the selected ID even when values match.
  await post({command:'new-problem',problem:{...following,srcPath:'C:/offline/reused.cpp',tests:[
    {id:1,input:'same',output:'same'}, {id:2,input:'same',output:'same'}]}});
  const reusedInput=document.querySelector('.input-textarea');
  const reusedExpected=document.querySelector('.expected-textarea');
  props(document.querySelector('#testcase-tab-2')).onClick(); await wait();
  assert.equal(document.querySelector('.input-textarea'),reusedInput);
  assert.equal(document.querySelector('.expected-textarea'),reusedExpected);
  props(reusedInput).onChange({target:{value:'second input'}}); await wait();
  props(reusedExpected).onChange({target:{value:'second expected'}}); await wait();
  props(document.querySelector('#testcase-tab-1')).onClick(); await wait();
  assert.equal(reusedInput.value,'same');
  assert.equal(reusedExpected.value,'same');
  props(document.querySelector('#testcase-tab-2')).onClick(); await wait();
  assert.equal(reusedInput.value,'second input');
  assert.equal(reusedExpected.value,'second expected');

  // Hide exactly one final line break in received output; copy keeps raw data.
  const endings={...following,srcPath:'C:/offline/line-endings.cpp',tests:[{id:1,input:'input\n',output:'expected\n'}]};
  await post({command:'new-problem',problem:endings});
  let copied;
  navigator.clipboard={writeText:async text=>{copied=text;}};
  for(const [index,[raw,displayed]] of [
    ['line\n','line'],['line\n\n','line\n'],['line\r\n','line'],
    ['line\r\n\r\n','line\n'],['line\r','line'],['line','line'],['',''],
  ].entries()){
    const runId='line-'+index;
    await post({command:'local-run-state',state:{phase:'running',runId,srcPath:endings.srcPath,caseId:1}});
    await post({command:'run-single-result',runId,problem:endings,result:{...result,stdout:raw}});
    await post({command:'local-run-state',state:{phase:'idle'}});
    const received=document.querySelector('.received-textarea');
    assert.equal(received.value.replace(/\r\n?/g,'\n'),displayed);
    assert.equal(document.querySelector('.input-textarea').value,'input\n');
    assert.equal(document.querySelector('.expected-textarea').value,'expected\n');
    props(received.parentNode.querySelector('.clipboard')).onClick();await wait();
    assert.equal(copied,raw);
  }
}
run().then(() => process.exit(0), error => { process.stderr.write(error.stack); process.exit(1); });
`;
    const result = spawnSync(process.execPath, ['-e', script], {
        cwd: path.resolve(__dirname, '..', '..'),
        encoding: 'utf8',
        timeout: 10000,
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
}, 15000);
