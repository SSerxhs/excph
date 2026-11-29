const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ send, evaluate, root }) => {
    const screenshot = async (name) => {
        const result = await send('Page.captureScreenshot', { format: 'png' });
        const directory = path.resolve(root, '../../.cph');
        fs.mkdirSync(directory, { recursive: true });
        fs.writeFileSync(path.join(directory, `case-layout-${name}.png`), Buffer.from(result.data, 'base64'));
    };
    await send('Emulation.setDeviceMetricsOverride', {
        width: 720, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await evaluate(`(async () => {
        window.problem={name:'Case layout',url:'https://codeforces.com/problemset/problem/4/A',group:'',srcPath:'C:/fixture/case-layout.cpp',
            interactive:false,memoryLimit:256,timeLimit:1000,
            tests:[{id:1,input:'1 2\\n3 4',output:'7'}]};
        window.layoutRun=0;
        window.showLayoutResult=async(change={})=>{
            const runId='layout-'+(++layoutRun);
            await post({command:'local-run-state',state:{phase:'running',runId,srcPath:problem.srcPath,caseId:1}});
            await post({command:'run-single-result',runId,problem,result:{
                id:1,pass:true,code:0,signal:null,stdout:'7',stderr:'',time:1,timeOut:false,...change}});
            await post({command:'local-run-state',state:{phase:'idle'}});
        };
        await post({command:'new-problem',problem});await showLayoutResult();
        window.layoutGeometry=()=>{
            const input=document.querySelector('.input-textarea').getBoundingClientRect();
            const output=document.querySelector('.output-fields').getBoundingClientRect();
            const card=document.querySelector('.case').getBoundingClientRect();
            return {inputHeight:input.height,outputBottom:output.bottom,cardBottom:card.bottom,
                actionsTop:document.querySelector('.actions').getBoundingClientRect().top,
                resultsBottom:document.querySelector('.results').getBoundingClientRect().bottom,
                bottomMargin:parseFloat(getComputedStyle(document.querySelector('.case')).marginBottom),
                actual:document.querySelector('.received-textarea').value,
                expected:document.querySelector('.expected-textarea').value,
                overflow:document.documentElement.scrollWidth>innerWidth};
        };
    })()`);
    const initial = await evaluate('layoutGeometry()');
    await screenshot('filled');
    assert.ok(initial.inputHeight < 100, JSON.stringify(initial));
    assert.ok(initial.cardBottom <= initial.actionsTop - 4, JSON.stringify(initial));
    assert.ok(initial.cardBottom + initial.bottomMargin <= initial.resultsBottom + 1, JSON.stringify(initial));
    assert.equal(initial.overflow, false);
    await send('Emulation.setDeviceMetricsOverride', {
        width: 720, height: 1200, deviceScaleFactor: 1, mobile: false,
    });
    await evaluate('wait()');
    const taller = await evaluate('layoutGeometry()');
    assert.ok(Math.abs(taller.inputHeight - initial.inputHeight) <= 1, JSON.stringify({ initial, taller }));
    await send('Emulation.setDeviceMetricsOverride', {
        width: 320, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await evaluate('wait()');
    const narrow = await evaluate('layoutGeometry()');
    assert.ok(narrow.inputHeight < 100, JSON.stringify(narrow));
    assert.equal(narrow.overflow, false);
    const controls = await evaluate(`(() => {
        const dot=document.querySelector('.testcase-add .testcase-dot').getBoundingClientRect();
        const plus=document.querySelector('.testcase-add svg').getBoundingClientRect();
        const actual=document.querySelector('.received-textarea');
        return {plusOffset:Math.abs(dot.top+dot.height/2-plus.top-plus.height/2),
            outputOverflow:getComputedStyle(actual).overflowY,
            deleteAtTop:document.querySelector('.delete-problem').getBoundingClientRect().top<document.querySelector('.meta').getBoundingClientRect().top,
            deleteColor:getComputedStyle(document.querySelector('.delete-problem')).color,
            footerDelete:document.querySelector('.actions .delete-btn')!==null,
            runProfiles:[...document.querySelectorAll('.actions .main-btn')].map(x=>x.dataset.runProfile)};
    })()`);
    assert.ok(controls.plusOffset < 1, JSON.stringify(controls));
    assert.equal(controls.outputOverflow, 'hidden');
    assert.equal(controls.deleteAtTop, true);
    assert.notEqual(controls.deleteColor, 'rgb(255, 255, 255)');
    assert.equal(controls.footerDelete, false);
    assert.deepEqual(controls.runProfiles, ['1']);
    const namedControls = await evaluate(`(async()=>{
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',runProfiles:[
            {id:1,name:'调试检查'.repeat(20)},{id:2,name:'优化运行'.repeat(20)}]}});
        return {overflow:document.documentElement.scrollWidth>innerWidth,
            all:[...document.querySelectorAll('.actions .main-btn')].map(x=>({id:x.dataset.runProfile,text:x.textContent.trim(),title:x.title})),
            single:[...document.querySelectorAll('.case-run-btn')].map(x=>({id:x.dataset.runProfile,text:x.textContent.trim(),title:x.title,
                visibleTextWidth:x.querySelector('.action-text').getBoundingClientRect().width,
                ellipsis:getComputedStyle(x.querySelector('.action-text')).textOverflow})),
            deleteText:document.querySelector('.delete-testcase').textContent.trim(),
            deleteIcon:document.querySelector('.delete-testcase .codicon')!==null,
            deleteStyle:getComputedStyle(document.querySelector('.delete-testcase')).backgroundColor,
            problemDeleteStyle:getComputedStyle(document.querySelector('.delete-problem')).backgroundColor,
            submitWidth:document.querySelector('.submit-btn').getBoundingClientRect().width};
    })()`);
    assert.equal(namedControls.overflow, false, JSON.stringify(namedControls));
    assert.deepEqual(namedControls.all.map(x=>x.id), ['1','2']);
    assert.deepEqual(namedControls.single.map(x=>x.id), ['1','2']);
    for (const [index, name] of ['调试检查'.repeat(20),'优化运行'.repeat(20)].entries()) {
        assert.equal(namedControls.all[index].text, name);
        assert.equal(namedControls.single[index].text, name);
        assert.ok(namedControls.all[index].title.startsWith(name));
        assert.ok(namedControls.single[index].title.startsWith(name));
        assert.ok(namedControls.single[index].visibleTextWidth > 10, JSON.stringify(namedControls));
        assert.equal(namedControls.single[index].ellipsis, 'ellipsis');
    }
    assert.equal(namedControls.deleteText, '删除本测试点');
    assert.equal(namedControls.deleteIcon, false);
    assert.equal(namedControls.deleteStyle, namedControls.problemDeleteStyle);
    assert.equal(namedControls.submitWidth, 28);
    await screenshot('named');
    const multiple = await evaluate(`(async()=>{
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',runProfiles:[
            {id:4,name:'调试'},{id:7,name:'优化'},{id:9,name:'检查'}]}});
        return {all:[...document.querySelectorAll('.actions .main-btn')].map(x=>x.dataset.runProfile),
            single:[...document.querySelectorAll('.case-run-btn')].map(x=>x.dataset.runProfile),
            overflow:document.documentElement.scrollWidth>innerWidth};
    })()`);
    assert.deepEqual(multiple.all, ['4','7','9']);
    assert.deepEqual(multiple.single, ['4','7','9']);
    assert.equal(multiple.overflow, false);
    await evaluate(`post({command:'output-view-settings',settings:{outputLayout:'sideBySide',runProfiles:[{id:1,name:'运行'}]}})`);
    await evaluate(`showLayoutResult({pass:false,code:3221225477,
        exitDescription:'内存访问冲突',stderr:'cerr diagnostic\\nsecond line'})`);
    const diagnostic = await evaluate(`(() => ({...layoutGeometry(),
        errorTop:document.querySelector('.runtime-failure-details').getBoundingClientRect().top,
        stderrTop:document.querySelector('.stderror-textarea').getBoundingClientRect().top}))()`);
    assert.ok(Math.abs(diagnostic.inputHeight - narrow.inputHeight) <= 1, JSON.stringify(diagnostic));
    assert.ok(diagnostic.errorTop >= diagnostic.outputBottom, JSON.stringify(diagnostic));
    assert.ok(diagnostic.stderrTop > diagnostic.outputBottom, JSON.stringify(diagnostic));
    await screenshot('cerr');
    await evaluate(`showLayoutResult({pass:null,checkerVerdict:'ERR',checkerError:'判题错误示例'})`);
    const checkerError = await evaluate(`(() => ({...layoutGeometry(),
        errorTop:document.querySelector('[role=alert]').getBoundingClientRect().top}))()`);
    assert.ok(checkerError.errorTop >= checkerError.outputBottom, JSON.stringify(checkerError));
    await evaluate(`showLayoutResult({checkerRun:{stdout:'hidden checker detail',stderr:'',code:0}})`);
    assert.equal(await evaluate(`document.querySelector('.case details')===null`), true);
    await evaluate(`(async () => {await showLayoutResult();document.querySelector('.input-toggle').click();await wait();})()`);
    assert.equal(await evaluate(`document.querySelector('.input-toggle').getAttribute('aria-expanded')`), 'false');
    assert.equal(await evaluate(`document.querySelector('.input-textarea')===null`), true);
    assert.equal(await evaluate(`document.querySelector('.received-textarea').value`), '7');
    assert.equal(await evaluate(`document.querySelector('.expected-textarea').value`), '7');
    await screenshot('collapsed');
    await evaluate(`(async () => {document.querySelector('.input-container > .clipboard').click();await wait();})()`);
    assert.equal(await evaluate('copied'), '1 2\n3 4');
    await evaluate(`(async () => {document.querySelector('.input-toggle').click();await wait();})()`);
    assert.equal(await evaluate(`document.querySelector('.input-textarea').value`), '1 2\n3 4');
    assert.ok((await evaluate('layoutGeometry()')).inputHeight < 100);
    await evaluate(`(async () => {
        problem={...problem,tests:[{id:1,input:Array.from({length:300},(_,i)=>String(i)).join('\\n'),output:'7'}]};
        await post({command:'new-problem',problem});
    })()`);
    const longInput = await evaluate(`(() => {const field=document.querySelector('.input-textarea');return {
        height:field.clientHeight,scroll:field.scrollHeight,lines:field.value.split('\\n').length,
        bottom:document.querySelector('.case').getBoundingClientRect().bottom,
        actionsTop:document.querySelector('.actions').getBoundingClientRect().top};})()`);
    assert.equal(longInput.lines, 300);
    assert.ok(longInput.scroll > longInput.height, JSON.stringify(longInput));
    assert.ok(longInput.bottom <= longInput.actionsTop - 4, JSON.stringify(longInput));
    await evaluate(`(async()=>{
        const field=document.querySelector('.input-textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'small');
        field.dispatchEvent(new Event('input',{bubbles:true}));field.blur();
        window.dispatchEvent(new Event('blur'));await wait();
        problem={...problem,tests:problem.tests.map(test=>test.id===1?{...test,input:'small'}:test)};
    })()`);
    assert.ok((await evaluate('layoutGeometry()')).inputHeight < 100);
    await evaluate(`showLayoutResult({stdout:Array(200).fill('output').join('\\n')})`);
    assert.equal(await evaluate(`document.querySelector('.received-textarea').value.split('\\n').length`), 200);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.received-textarea')).overflowY`), 'auto');
    await evaluate(`showLayoutResult({stdout:'7'})`);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.received-textarea')).overflowY`), 'hidden');
    await evaluate(`showLayoutResult({stdout:'x'.repeat(1000)})`);
    const singleLine = await evaluate(`(() => {const field=document.querySelector('.received-textarea');return {
        height:field.clientHeight,overflow:getComputedStyle(field).overflowY,
        width:field.clientWidth,scrollWidth:field.scrollWidth};})()`);
    assert.ok(singleLine.height > 100, JSON.stringify(singleLine));
    assert.equal(singleLine.overflow, 'auto');
    assert.ok(singleLine.scrollWidth <= singleLine.width + 1, JSON.stringify(singleLine));
    await evaluate(`(async () => {
        document.querySelector('.input-toggle').click();await wait();
        document.querySelector('.testcase-add').click();await wait();
    })()`);
    assert.equal(await evaluate(`document.querySelector('.input-toggle').getAttribute('aria-expanded')`), 'true');
    assert.equal(await evaluate(`document.activeElement===document.querySelector('.input-textarea')`), true);
};
