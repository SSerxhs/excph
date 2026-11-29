import { spawnSync } from 'child_process';
import path from 'path';

test('the mounted judge preserves results for source and expected edits, and only resets edited input', () => {
    const script = String.raw`
const assert = require('assert/strict');
const { parseHTML } = require(require.resolve('linkedom', { paths: [require('path').resolve('../chrome')] }));
const { window, document } = parseHTML('<html><body><div id="app"></div></body></html>');
global.window = window; global.document = document;
global.Event = window.Event;
window.requestAnimationFrame = fn => setTimeout(() => fn(0), 0);
window.cancelAnimationFrame = id => clearTimeout(id);
Object.defineProperty(global, 'navigator', { configurable: true, value: { userAgent:'offline', clipboard:{writeText:async text=>{global.copied=text;}} } });
window.console = {log(){}, error(){}, warn(){}, info(){}, debug(){}};
window.translations = {};
window.getComputedStyle = () => ({boxSizing:'border-box',width:'200px',paddingTop:'0',paddingBottom:'0',borderTopWidth:'0',borderBottomWidth:'0',getPropertyValue:()=>''});
window.fetch = async () => ({json:async()=>({})});
window.HTMLElement.prototype.scrollIntoView = () => {};
const sent=[];
global.vscodeApi={getState:()=>({}),setState(){},postMessage:m=>sent.push(m)};
const wait=()=>new Promise(resolve=>setTimeout(resolve,30));
const post=async data=>{const event=new window.Event('message');event.data=data;window.dispatchEvent(event);await wait();};
const props=node=>node[Object.keys(node).find(key=>key.startsWith('__reactProps$'))];
async function main(){
 require('./out/webview/frontend/App.js');await wait();
 let problem={name:'edits',url:'',group:'',srcPath:'C:/fixture/edits.cpp',interactive:false,memoryLimit:256,timeLimit:1000,
   tests:[{id:1,input:'one',output:'expected one'},{id:2,input:'two',output:'expected two'}]};
 const base={code:0,signal:null,stdout:'raw output\n\n',stderr:'raw error',pass:false,time:37,peakMemoryBytes:5242880,timeOut:false};
 const state=(runId,id)=>post({command:'local-run-state',state:{phase:'running',runId,srcPath:problem.srcPath,caseId:id}});
 const result=(runId,id,snapshot=problem)=>post({command:'run-single-result',runId,problem:snapshot,result:{...base,id}});
 const idle=()=>post({command:'local-run-state',state:{phase:'idle'}});
 const select=async id=>{props(document.querySelector('#testcase-tab-'+id)).onClick();await wait();};
 const edit=async(selector,value)=>{props(document.querySelector(selector)).onChange({target:{value}});await wait();};
 const verdict=id=>document.querySelector('#testcase-tab-'+id).getAttribute('data-verdict');
 await post({command:'new-problem',problem});
 await state('initial',1);await result('initial',1);await state('initial',2);await result('initial',2);await idle();await select(1);
 const before=document.querySelector('.case').innerHTML;
 await post({command:'source-changed',srcPath:problem.srcPath});
 assert.equal(document.querySelector('.code-modified-note').textContent,'代码已修改');
 assert.equal(document.querySelector('.case').innerHTML,before);
 assert.equal(verdict(1),'WA');assert.equal(verdict(2),'WA');
 await edit('.expected-textarea','changed expected');
 assert.equal(verdict(1),'WA');assert.equal(document.querySelector('.exec-time').textContent,'37 ms');
 assert.equal(document.querySelector('.stderror-textarea').value,'raw error');
 assert.equal(document.querySelector('.received-textarea').value,'raw output\n');
 const snapshot=problem;
 problem={...problem,tests:[{id:1,input:'one',output:'changed expected'},problem.tests[1]]};
 await post({command:'new-problem',problem});
 assert.equal(verdict(1),'WA');
 await state('fresh-one',1);await result('fresh-one',1);await idle();
 assert.ok(document.querySelector('.code-modified-note'),'other old source results still need the global note');
 await state('fresh-two',2);await result('fresh-two',2);await idle();
 assert.equal(document.querySelector('.code-modified-note'),null);
 await select(1);
 await edit('.expected-textarea','another expected');
 assert.equal(verdict(1),'WA');assert.equal(document.querySelector('.code-modified-note'),null);
 await state('input-in-flight',1);
 await edit('.input-textarea','changed input');
 await result('input-in-flight',1,snapshot);await idle();
 assert.equal(verdict(1),'UNTESTED');assert.equal(verdict(2),'WA');
 assert.equal(document.querySelector('.expected-textarea').value,'another expected');
 assert.equal(document.querySelector('.received-textarea').value,'raw output\n');
 assert.equal(document.querySelector('.exec-time'),null);assert.equal(document.querySelector('.exec-memory'),null);
 assert.equal(document.querySelector('.stderror-textarea'),null);assert.equal(document.querySelector('.result-verdict'),null);
 props(document.querySelector('.received-textarea').parentNode.querySelector('.clipboard')).onClick();await wait();
 assert.equal(global.copied,'raw output\n\n');
 problem={...problem,tests:[{id:1,input:'changed input',output:'another expected'},problem.tests[1]]};
 await post({command:'new-problem',problem});
 assert.equal(verdict(1),'UNTESTED');assert.equal(document.querySelector('.received-textarea').value,'raw output\n');
 await state('new-input',1);await result('new-input',1);await idle();
 assert.equal(verdict(1),'WA');assert.equal(document.querySelector('.exec-time').textContent,'37 ms');
 await state('source-in-flight',1);await post({command:'source-changed',srcPath:problem.srcPath});await result('source-in-flight',1);await idle();
 assert.equal(verdict(1),'WA');assert.ok(document.querySelector('.code-modified-note'));
 await post({command:'new-problem',problem:{...problem,srcPath:'C:/fixture/other.cpp'}});
 assert.equal(document.querySelector('.code-modified-note'),null);assert.equal(verdict(1),'UNTESTED');
}
main().then(()=>process.exit(0),error=>{process.stderr.write(error.stack);process.exit(1);});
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
