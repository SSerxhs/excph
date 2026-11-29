import { spawnSync } from 'child_process';
import path from 'path';

test('the mounted judge keeps each problem and background result across switches and webview recreation', () => {
    const script = String.raw`
const assert = require('assert/strict');
const {parseHTML} = require(require.resolve('linkedom', {paths:[require('path').resolve('../chrome')]}));
const {window,document} = parseHTML('<html><body><div id="app"></div></body></html>');
global.window=window;global.document=document;global.Event=window.Event;
window.requestAnimationFrame=fn=>setTimeout(()=>fn(0),0);
window.cancelAnimationFrame=id=>clearTimeout(id);
Object.defineProperty(global,'navigator',{configurable:true,value:{userAgent:'offline',clipboard:{writeText:async()=>{}}}});
window.console={log(){},error(){},warn(){},info(){},debug(){}};
window.translations={};
window.getComputedStyle=()=>({boxSizing:'border-box',width:'200px',paddingTop:'0',paddingBottom:'0',borderTopWidth:'0',borderBottomWidth:'0',getPropertyValue:()=>''});
window.fetch=async()=>({json:async()=>({})});
window.HTMLElement.prototype.scrollIntoView=()=>{};
let saved=process.argv[2]?JSON.parse(process.argv[2]):{legacyState:'unused'};
global.vscodeApi={getState:()=>saved,setState:value=>{saved=JSON.parse(JSON.stringify(value));},postMessage(){}};
const wait=()=>new Promise(resolve=>setTimeout(resolve,30));
const post=async data=>{const event=new window.Event('message');event.data=data;window.dispatchEvent(event);await wait();};
const props=node=>node[Object.keys(node).find(key=>key.startsWith('__reactProps$'))];
const problem=(srcPath,name,limit,checker)=>({srcPath,name,url:'',group:'',interactive:false,memoryLimit:256,timeLimit:1000,localTimeLimitMs:limit,customCheckerPath:checker,
 tests:[{id:1,input:name+' input 1',output:'1'},{id:2,input:name+' input 2',output:'2'}]});
const a=problem('C:/fixture/a.cpp','A',1000,'builtin:trimcmp');
const b=problem('C:/fixture/b.cpp','B',2000,'builtin:rcmp6');
const open=p=>post({command:'new-problem',problem:p});
const state=(p,runId,id)=>post({command:'local-run-state',state:{phase:'running',srcPath:p.srcPath,runId,caseId:id}});
const result=(p,runId,id,stdout,time=37)=>post({command:'run-single-result',problem:p,runId,result:{id,stdout,stderr:'diagnostic '+stdout,code:0,signal:null,time,peakMemoryBytes:5242880,timeOut:false,pass:id===1}});
const idle=()=>post({command:'local-run-state',state:{phase:'idle'}});
const verdict=id=>document.querySelector('#testcase-tab-'+id).getAttribute('data-verdict');
const selected=()=>document.querySelector('[role=tab][aria-selected=true]').id;
const note=()=>document.querySelector('.code-modified-note');
async function main(){
 require('./out/webview/frontend/App.js');await wait();
 await open(a);
 if(process.argv[1]==='restore'){
  assert.equal(verdict(1),'AC');assert.equal(verdict(2),'WA');
  assert.equal(selected(),'testcase-tab-2');
  assert.equal(document.querySelector('.received-textarea').value,'background output');
  assert.equal(document.querySelector('.exec-time').textContent,'57 ms');
  assert.ok(note());
  await open(b);assert.equal(verdict(1),'AC');assert.equal(verdict(2),'UNTESTED');
  assert.equal(document.querySelector('.received-textarea').value,'B output');assert.equal(note(),null);
 }else{
  await post({command:'source-changed',srcPath:a.srcPath});
  assert.equal(note(),null,'editing before the first test must not show a modified note');
  await state(a,'a-first',1);await result(a,'a-first',1,'A first');
  await state(a,'a-first',2);await result(a,'a-first',2,'A second');await idle();
  assert.equal(note(),null);assert.equal(verdict(1),'AC');assert.equal(verdict(2),'WA');
  assert.equal(selected(),'testcase-tab-2');
  await open(b);assert.equal(note(),null);assert.equal(verdict(1),'UNTESTED');
  await post({command:'source-changed',srcPath:b.srcPath});assert.equal(note(),null);
  await state(b,'b-first',1);await result(b,'b-first',1,'B output',13);await idle();
  await post({command:'source-changed',srcPath:a.srcPath});assert.equal(note(),null);
  await open(a);
  assert.equal(selected(),'testcase-tab-2');assert.equal(verdict(1),'AC');assert.equal(verdict(2),'WA');
  assert.equal(document.querySelector('.received-textarea').value,'A second');
  assert.equal(document.querySelector('.stderror-textarea').value,'diagnostic A second');
  assert.equal(document.querySelector('.exec-time').textContent,'37 ms');
  assert.ok(document.querySelector('.exec-memory').textContent.includes('5'));assert.ok(note());
  await open(undefined);await open(a);
  assert.equal(verdict(2),'WA');assert.equal(selected(),'testcase-tab-2');
  await state(a,'background',2);await open(b);
  await post({command:'source-changed',srcPath:a.srcPath});
  await result(a,'background',2,'background output',57);await idle();
  assert.equal(verdict(1),'AC');assert.equal(verdict(2),'UNTESTED');assert.equal(note(),null);
  await open(a);
  assert.equal(verdict(1),'AC');assert.equal(verdict(2),'WA');
  assert.equal(document.querySelector('.received-textarea').value,'background output');
  assert.equal(document.querySelector('.exec-time').textContent,'57 ms');assert.ok(note());
  await result(a,'a-first',2,'late output');
  assert.equal(document.querySelector('.received-textarea').value,'background output');
  // Input changes made while another problem is visible only clear that point.
  await open(b);
  const changed={...a,tests:[{...a.tests[0],input:'changed input'},a.tests[1]]};
  await open(changed);assert.equal(verdict(1),'UNTESTED');assert.equal(verdict(2),'WA');
  await state(a,'a-restore',1);await result(changed,'a-restore',1,'A first');await idle();
  // Restore the original input for the persisted-state recreation below.
  await open(a);await state(a,'a-original',1);await result(a,'a-original',1,'A first');await idle();
  props(document.querySelector('#testcase-tab-2')).onClick();await wait();
  const remote={...a,srcPath:'C:/fixture/submit.cpp',url:'https://codeforces.com/contest/4/problem/A'};
  await open(remote);
  props(document.querySelector('.submit-btn')).onClick();await wait();
  const noConnectionBanner=()=>{
   assert.ok(!document.body.textContent.includes('正在等待浏览器后端自动连接'));
   assert.ok(!document.body.textContent.includes('如需登录、报名或完成网站验证'));
  };
  noConnectionBanner();
  const submission={jobId:'fixture-job',sequence:0,timestamp:new Date().toISOString(),oj:'codeforces',
   problem:{url:remote.url,id:'4A',contestId:'4',index:'A'},language:'cpp'};
  for(const [sequence,[state,verdict]] of [
   ['queued','QUEUE'],['dispatched','SUBMIT'],['submitted','JUDGING'],['judging','JUDGING'],
   ['needs_user_action','ACTION'],['accepted','AC'],['cancelled','CANCEL'],
  ].entries()){
   const event={...submission,sequence,state,protocolVersion:1};
   await post({command:'submission-status',event,history:[event]});
   noConnectionBanner();
   assert.equal(document.querySelector('.submission-history-row').dataset.verdict,verdict);
  }
  await post({command:'submission-snapshot',paired:true,connected:true,history:[{...submission,state:'judging'}]});
  noConnectionBanner();
  await post({command:'waiting-for-submit'});noConnectionBanner();
  await post({command:'submit-finished'});noConnectionBanner();
 }
 assert.deepEqual(Object.keys(saved),['judgeViews']);
 process.stdout.write(JSON.stringify(saved));
}
main().then(()=>process.exit(0),error=>{process.stderr.write(error.stack);process.exit(1);});
`;
    const run = (mode: string, saved?: string) => {
        const result = spawnSync(process.execPath, ['-e', script, mode, ...(saved ? [saved] : [])], {
            cwd: path.resolve(__dirname, '..', '..'),
            encoding: 'utf8',
            timeout: 15000,
        });
        expect(result.error).toBeUndefined();
        expect(result.stderr).toBe('');
        expect(result.status).toBe(0);
        return result.stdout;
    };
    run('restore', run('fresh'));
}, 35000);
