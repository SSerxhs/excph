import { spawnSync } from 'child_process';
import path from 'path';

test('settings DOM preserves edits across acknowledgements, supports navigation, scope and errors', () => {
    const script = String.raw`
const assert = require('assert/strict');
const vm = require('vm');
const path = require('path');
const {parseHTML} = require(require.resolve('linkedom', {paths:[path.resolve('../chrome')]}));
const {settingsHtml} = require('./out/settings/SettingsPage');
const {readSettingsCatalog} = require('./out/settings/SettingsCatalog');
const html = settingsHtml('fixture-nonce');
const {window, document} = parseHTML(html);
// linkedom lacks the native select value setter and focus/scroll geometry.
Object.defineProperty(window.HTMLSelectElement.prototype, 'value', {
  configurable:true,
  get() { return this.querySelector('option[selected]')?.value ?? this.querySelector('option')?.value ?? ''; },
  set(value) { for(const option of this.querySelectorAll('option')) { if(option.value === value) option.setAttribute('selected',''); else option.removeAttribute('selected'); } }
});
window.scrollTo = () => {};
const messages = [];
const saved = [];
const context = vm.createContext({
  window, document, HTMLInputElement:window.HTMLInputElement,
  navigator:{platform:process.platform==='darwin'?'MacIntel':'Win32'},
  HTMLSelectElement:window.HTMLSelectElement,
  HTMLElement:window.HTMLElement,
  acquireVsCodeApi: () => ({getState:()=>({}), setState:s=>saved.push(s), postMessage:m=>messages.push(m)})
});
vm.runInContext(document.querySelector('script').textContent, context);
const post = data => {const event = new window.Event('message'); event.data=data; window.dispatchEvent(event);};
const data = {
  scope:'user', workspaceAvailable:true,
  shortcuts:[{command:'cph.runTestCases',key:'ctrl+alt+[KeyB]',name:'运行'},{command:'cph.submitSolution',key:'ctrl+alt+[KeyS]',name:'提交'}],
  shortcutCodes:['KeyB','KeyS','KeyQ','KeyR'],
  settings:readSettingsCatalog(process.cwd()).map(d=>({...d,value:d.defaultValue,effective:d.defaultValue,overridden:false,explicit:false})),
  languages:[{id:'cpp',label:'C++',enabled:true,template:'',fields:[],runs:[{id:1,fields:[{key:'name',label:'名称',value:'优化'},{key:'command',label:'编译命令',value:'g++'},{key:'args',label:'编译参数',value:'-g'}]}]}]
};
post({type:'snapshot',snapshot:data});
assert.equal(document.querySelectorAll('[data-section]').length,6);
assert.equal(document.querySelectorAll('[id^="field-setting:"]').length, data.settings.length);
const languageCard=document.querySelector('[data-language="cpp"]');
const languageToggle=document.getElementById('field-language:cpp:enabled');
const languageOptions=languageCard.querySelector('.language-options');
assert.equal(languageToggle.closest('.language-options'),null);
assert.equal(languageOptions.hidden,true);
languageToggle.checked=false;
languageToggle.dispatchEvent(new window.Event('change'));
assert.equal(messages.at(-1).type,'toggle');
assert.equal(messages.at(-1).enabled,false);
assert.equal(languageOptions.hidden,true);
post({type:'result',requestId:messages.at(-1).requestId,ok:true});
const disclosure=languageCard.querySelector('.language-disclosure');
disclosure.click();
assert.equal(languageOptions.hidden,false);
assert.equal(disclosure.getAttribute('aria-expanded'),'true');
const field = key => document.getElementById('field-setting:'+key);
const commandInput=document.getElementById('field-language:cpp:run:1:command');
assert.ok(commandInput);
assert.equal(field('run.secondEnabled'),null);
assert.equal(field('run.secondName'),null);
assert.equal(field('general.wordRegex'),null);
assert.equal(field('general.doTemplateFileVariableReplacement'),null);
assert.equal(document.querySelector('[id*="outputArg"]'),null);
assert.equal(document.getElementById('shortcut-cph.runTestCases').closest('.setting').querySelector('label').textContent,'运行快捷键');
const edit = (input,value) => {input.value=value;input.dispatchEvent(new window.Event('input'));input.dispatchEvent(new window.Event(input.id==='field-setting:general.timeOut'?'blur':'change'));};
languageOptions.querySelector('.add-run').click();
assert.equal(messages.at(-1).type,'add-run');
assert.equal(messages.at(-1).language,'cpp');
data.languages[0].runs.push({id:2,fields:[{key:'name',label:'名称',value:'优化'},{key:'command',label:'编译命令',value:'g++'},{key:'args',label:'编译参数',value:'-O2'}]});
data.shortcuts[0].name='运行 1';
data.shortcuts.push({command:'cph.runTestCases2',key:'',name:'运行 2'});
post({type:'result',requestId:messages.at(-1).requestId,ok:true,snapshot:data});
assert.equal(languageOptions.querySelectorAll('.run-group').length,2);
assert.equal(languageOptions.querySelectorAll('.run-group .setting').length,6);
assert.equal(document.getElementById('field-language:cpp:run:2:args').value,'-O2');
assert.equal(document.getElementById('shortcut-cph.runTestCases2').closest('.setting').dataset.applicable,'true');
languageOptions.querySelector('[data-run-id="2"] .delete-run').click();
assert.equal(messages.at(-1).type,'delete-run');
assert.equal(messages.at(-1).runId,2);
data.languages[0].runs.pop();data.shortcuts.pop();data.shortcuts[0].name='运行';
post({type:'result',requestId:messages.at(-1).requestId,ok:true,snapshot:data});
assert.equal(languageOptions.querySelectorAll('.run-group').length,1);
assert.equal(languageOptions.querySelector('.delete-run').disabled,true);
assert.equal(document.getElementById('shortcut-cph.runTestCases2').closest('.setting').dataset.applicable,'false');
assert.equal(document.getElementById('field-language:cpp:run:1:command'),commandInput);
document.querySelector('[data-tab="local"]').click();
const timeout = field('general.timeOut');
edit(timeout,'5');
const first = messages.at(-1);
assert.equal(first.type,'setting'); assert.equal(first.value,5000); assert.equal(first.scope,'user');
timeout.value='6'; timeout.dispatchEvent(new window.Event('input'));
data.settings.find(d=>d.key==='general.timeOut').value=5000;
post({type:'result', requestId:first.requestId,ok:true,snapshot:data});
assert.equal(timeout.value,'6');
assert.equal(field('general.timeOut'),timeout);
timeout.dispatchEvent(new window.Event('blur'));
const second=messages.at(-1);
post({type:'result',requestId:second.requestId,ok:false,error:'Fixture write denied',snapshot:data});
assert.equal(timeout.value,'6');
assert.ok(document.getElementById('save-status').textContent.includes('Fixture write denied'));
const languageCommand=document.getElementById('field-language:cpp:run:1:command');
edit(languageCommand,'clang++');
assert.equal(messages.at(-1).field,'command');
assert.equal(messages.at(-1).language,'cpp');
const select=document.getElementById('scope');
select.value='workspace';select.dispatchEvent(new window.Event('change'));
assert.equal(messages.at(-1).type,'scope');
data.scope='workspace';
data.settings.find(d=>d.key==='general.timeOut').value=8000;
data.settings.find(d=>d.key==='general.timeOut').explicit=true;
post({type:'snapshot',snapshot:data});
assert.equal(timeout.value,'8');
post({type:'select-section',section:'languages'});
assert.equal(document.querySelector('[data-section="languages"]').hidden,false);
assert.equal(document.getElementById('scope-row').hidden,true);
const search=document.getElementById('search');
search.value='Python'; search.dispatchEvent(new window.Event('input'));
assert.equal(document.querySelector('[data-section="browser"]').hidden,false);
assert.equal(document.querySelector('[data-section="local"]').hidden,true);
data.workspaceAvailable=false; data.scope='user';
post({type:'snapshot',snapshot:data});
assert.equal(select.value,'user');
assert.equal(select.querySelector('option[value=workspace]').disabled,true);
post({type:'select-section',section:'local'});
const shortcutInput=document.getElementById('shortcut-cph.runTestCases');
const shortcutRow=shortcutInput.closest('.setting');
const shortcutButton=shortcutRow.querySelector('button');
const shortcutCancel=shortcutRow.querySelectorAll('button')[1];
const shortcutStatus=shortcutRow.querySelector('[role=status]');
const recordShortcut=code=>{
  shortcutButton.click();
  const capture=messages.at(-1);
  assert.equal(capture.type,'shortcut-capture');
  assert.equal(capture.active,true);
  assert.equal(shortcutStatus.textContent,'');
  assert.equal(shortcutStatus.classList.contains('warning'),false);
  post({type:'shortcut-capture',requestId:capture.requestId,active:true});
  const keydown=new window.Event('keydown',{bubbles:true,cancelable:true});
  Object.assign(keydown,{code,ctrlKey:true,shiftKey:false,altKey:false,metaKey:false,
    repeat:false,isComposing:false,getModifierState:()=>false});
  shortcutInput.dispatchEvent(keydown);
  shortcutButton.click();
  const request=messages.at(-1);
  assert.equal(request.type,'shortcut');
  assert.equal(request.key,'ctrl+['+code+']');
  return request;
};
const warnedShortcut=recordShortcut('KeyQ');
data.shortcuts[0].key='ctrl+[KeyQ]';
post({type:'result',requestId:warnedShortcut.requestId,ok:true,
  warning:'已保存；可能与其他快捷键冲突。',snapshot:data});
assert.equal(shortcutInput.value,'Ctrl + Q');
assert.equal(shortcutInput.classList.contains('recording'),false);
assert.equal(shortcutButton.textContent,'设置');
assert.equal(shortcutCancel.hidden,true);
assert.equal(messages.at(-1).type,'shortcut-capture');
assert.equal(messages.at(-1).active,false);
assert.equal(shortcutStatus.textContent,'已保存；可能与其他快捷键冲突。');
assert.equal(shortcutStatus.classList.contains('warning'),true);
assert.equal(shortcutStatus.classList.contains('error'),false);
assert.equal(document.getElementById('save-status').textContent,'');
post({type:'snapshot',snapshot:data});
window.dispatchEvent(new window.Event('blur'));
assert.equal(shortcutStatus.textContent,'已保存；可能与其他快捷键冲突。');
const deniedShortcut=recordShortcut('KeyR');
post({type:'result',requestId:deniedShortcut.requestId,ok:false,
  error:'运行快捷键不能重复。',snapshot:data});
assert.equal(shortcutInput.classList.contains('recording'),true);
assert.equal(shortcutStatus.classList.contains('error'),true);
assert.equal(shortcutStatus.classList.contains('warning'),false);
assert.ok(shortcutStatus.textContent.includes('运行快捷键不能重复。'));
shortcutCancel.click();
assert.equal(shortcutInput.value,'Ctrl + Q');
const cleanShortcut=recordShortcut('KeyR');
data.shortcuts[0].key='ctrl+[KeyR]';
post({type:'result',requestId:cleanShortcut.requestId,ok:true,snapshot:data});
assert.equal(shortcutInput.value,'Ctrl + R');
assert.equal(shortcutInput.classList.contains('recording'),false);
assert.equal(shortcutStatus.textContent,'');
assert.equal(shortcutStatus.classList.contains('warning'),false);
assert.equal(shortcutStatus.classList.contains('error'),false);
assert.ok(saved.length > 0);
console.log('Settings DOM assertions passed');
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
