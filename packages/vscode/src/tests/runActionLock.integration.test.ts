import { spawnSync } from 'child_process';
import path from 'path';

test('the run guard ends on completion and is not restarted by backend acknowledgement', () => {
    const script = String.raw`
const assert=require('assert/strict');
const {parseHTML}=require(require.resolve('linkedom',{paths:[require('path').resolve('../chrome')]}));
const {window,document}=parseHTML('<html><body><div id="app"></div></body></html>');
global.window=window;global.document=document;
global.Event=window.Event;
Object.defineProperty(global,'navigator',{configurable:true,value:{userAgent:'offline'}});
window.console={log(){},error(){},warn(){},info(){},debug(){}};
window.translations={};
window.getComputedStyle=()=>({boxSizing:'border-box',width:'200px',paddingTop:'0',paddingBottom:'0',borderTopWidth:'0',borderBottomWidth:'0',getPropertyValue:()=>''});
window.fetch=async()=>({json:async()=>({})});
window.HTMLElement.prototype.scrollIntoView=()=>{};
const realSetTimeout=setTimeout;
const realClearTimeout=clearTimeout;
window.requestAnimationFrame=fn=>realSetTimeout(()=>fn(0),0);
window.cancelAnimationFrame=id=>realClearTimeout(id);
let now=0,nextTimer=0;const timers=new Map();
window.setTimeout=(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,due:now+ms});return id;};
window.clearTimeout=id=>timers.delete(id);
const advance=ms=>{now+=ms;for(const [id,timer]of [...timers])if(timer.due<=now){timers.delete(id);timer.fn();}};
const sent=[];
global.vscodeApi={getState:()=>({}),setState(){},postMessage:message=>sent.push(message)};
const wait=()=>new Promise(resolve=>realSetTimeout(resolve,30));
const emit=data=>{const event=new window.Event('message');event.data=data;window.dispatchEvent(event);};
const post=async data=>{emit(data);await wait();};
const props=node=>node[Object.keys(node).find(key=>key.startsWith('__reactProps$'))];
const button=()=>props(document.querySelector('.main-btn'));
const count=command=>sent.filter(message=>message.command===command).length;
async function main(){
 require('./out/webview/frontend/App.js');await wait();
 const problem={name:'lock',url:'',group:'',srcPath:'C:/fixture/lock.cpp',interactive:false,memoryLimit:256,timeLimit:1000,tests:[{id:1,input:'',output:''}]};
 await post({command:'new-problem',problem});
 const state=(runId,phase='compiling')=>post({command:'local-run-state',state:{phase,runId,srcPath:problem.srcPath,caseId:1}});
 const idle=()=>post({command:'local-run-state',state:{phase:'idle'}});
 // A double click submits once, but acknowledgement cannot restart its timer.
 button().onClick();button().onClick();await wait();
 assert.equal(count('run-all-and-save'),1);assert.equal(button().disabled,true);
 advance(400);await state('delayed-ack');
 assert.equal(button().disabled,true);
 advance(99);await wait();assert.equal(button().disabled,true);
 advance(1);await wait();assert.equal(button().disabled,false);
 button().onClick();button().onClick();await wait();
 assert.equal(count('cancel-local-run'),1);assert.equal(button().disabled,true);
 // Stop completion releases its guard immediately, too.
 await idle();assert.equal(button().disabled,false);
 button().onClick();await wait();assert.equal(count('run-all-and-save'),2);
 await state('fast-success','running');await idle();
 assert.equal(button().disabled,false);
 // The next run can start without waiting for the previous run's half second.
 button().onClick();await wait();assert.equal(count('run-all-and-save'),3);
 await state('compile-fail');
 await post({command:'compiling-stop',success:false,runId:'compile-fail',srcPath:problem.srcPath});
 await idle();assert.equal(button().disabled,false);
 // Shortcut-triggered runs get the same guard, only once across phase changes.
 await state('shortcut');assert.equal(button().disabled,true);
 advance(300);await state('shortcut','running');
 advance(200);await wait();assert.equal(button().disabled,false);
 await state('shortcut','checking');assert.equal(button().disabled,false);
 await state('shortcut','cancelling');assert.equal(button().disabled,true);
 await idle();assert.equal(button().disabled,false);
 // Both backend notifications may arrive in one React batch.
 button().onClick();await wait();assert.equal(button().disabled,true);
 emit({command:'local-run-state',state:{phase:'running',runId:'instant',srcPath:problem.srcPath,caseId:1}});
 emit({command:'local-run-state',state:{phase:'idle'}});
 await wait();assert.equal(button().disabled,false);
 // A rejected start may report idle without ever entering busy.
 button().onClick();await wait();assert.equal(button().disabled,true);
 await idle();assert.equal(button().disabled,false);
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
