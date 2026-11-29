const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ send, evaluate, root }) => {
    const font = fs
        .readFileSync(path.join(root, 'dist', 'codicon.ttf'))
        .toString('base64');
    const iconStyles = fs
        .readFileSync(path.join(root, 'dist', 'codicon.css'), 'utf8')
        .replace(/url\([^)]*\)/g, `url("data:font/ttf;base64,${font}")`);
    await evaluate(
        `(() => {const style=document.createElement('style');style.textContent=${JSON.stringify(
            iconStyles,
        )};document.head.append(style);})()`,
    );
    const { translations } = require(
        path.join(root, 'out', 'webview', 'translations.js'),
    );
    await evaluate(
        `window.translations = ${JSON.stringify(
            translations['zh-cn'] ?? translations.zh,
        )};`,
    );
    await evaluate(`(async () => {
        document.body.className = 'vscode-dark';
        document.body.style.cssText = 'background:#1e1e1e;color:#ddd';
        document.body.style.setProperty('--vscode-foreground', '#ddd');
        document.body.style.setProperty('--vscode-descriptionForeground', '#999');
        window.problem = {name:'A. A + B Problem', url:'https://codeforces.com/contest/4/problem/A', group:'',
            srcPath:'C:/offline/selector.cpp', interactive:false, memoryLimit:256, timeLimit:1000,
            tests:Array.from({length:24}, (_,i)=>({id:i+1,
                input:i===1?'6 4\\n1 2 3 4\\n5 8 13 21\\n34 55 89 144\\n233 377 610 987\\n0 -1 -2 -3':(i+1)+' '+(i+2),
                output:String(i*2+3)}))};
        await post({command:'new-problem',problem});
        for (const [index, change] of [
            [0,{pass:true}], [1,{pass:false}], [2,{pass:false,code:42}],
            [3,{pass:false,timeOut:true}], [4,{pass:null,checkerError:'检查器运行失败'}],
            [5,{pass:true,stderr:'debug',stderrWarning:false}]
        ]) {
            const id=index+1;
            await post({command:'local-run-state',state:{phase:'running',runId:'palette',srcPath:problem.srcPath,caseId:id}});
            await post({command:'run-single-result',runId:'palette',problem,
                result:{id,code:0,signal:null,stdout:problem.tests[index].output,stderr:'',time:12,peakMemoryBytes:5*1048576,timeOut:false,...change}});
        }
        await post({command:'local-run-state',state:{phase:'idle'}});
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide'}});
        document.querySelector('#testcase-tab-2').click(); await wait();
    })()`);
    for (const width of [720, 320]) {
        await send('Emulation.setDeviceMetricsOverride', {
            width,
            height: 720,
            deviceScaleFactor: 1,
            mobile: false,
        });
        await evaluate('wait()');
        const layout = await evaluate(`(() => {
            const tabs = [...document.querySelectorAll('.testcase-tab')];
            return {cases:document.querySelectorAll('.case').length,
                wraps:new Set(tabs.map(t=>t.getBoundingClientRect().top)).size,
                overflow:document.documentElement.scrollWidth > innerWidth,
                selected:document.querySelector('[role=tab][aria-selected=true]').id,
                colors:tabs.slice(0,6).map(t=>getComputedStyle(t.querySelector('.testcase-dot')).backgroundColor),
                selectedBorder:getComputedStyle(tabs[1]).borderTopWidth,
                selectedBackground:getComputedStyle(tabs[1]).backgroundColor,
                selectedMarker:getComputedStyle(tabs[1],'::after').opacity,
                otherMarker:getComputedStyle(tabs[0],'::after').opacity};
        })()`);
        assert.equal(layout.cases, 1);
        assert.equal(layout.selected, 'testcase-tab-2');
        if (layout.overflow) {
            console.error(JSON.stringify(await evaluate(`(() => ({
                viewport:{inner:innerWidth,client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth},
                elements:[...document.querySelectorAll('body *')].map(element=>{
                    const rect=element.getBoundingClientRect();const style=getComputedStyle(element);
                    return {tag:element.tagName,class:element.className,left:rect.left,right:rect.right,width:rect.width,position:style.position,visibility:style.visibility};
                }).filter(element=>element.width>0&&element.visibility!=='hidden'&&(element.right>innerWidth||element.left<0)).slice(0,30)
            }))()`)));
        }
        assert.equal(layout.overflow, false, JSON.stringify(layout));
        assert.equal(new Set(layout.colors).size, 6);
        if (width === 320) assert.ok(layout.wraps > 1, JSON.stringify(layout));
        assert.equal(layout.selectedBorder, '0px');
        assert.equal(layout.selectedBackground, 'rgba(0, 0, 0, 0)');
        assert.equal(layout.selectedMarker, '1');
        assert.equal(layout.otherMarker, '0');
        console.log(JSON.stringify({ testcaseNavigation: width, ...layout }));
    }
    await evaluate(`(async()=>{document.querySelector('#testcase-tab-6').click();await wait();})()`);
    const acceptedStderr = await evaluate(`(() => ({
        tabVerdict:document.querySelector('#testcase-tab-6').dataset.verdict,
        caseVerdict:document.querySelector('.case').dataset.verdict,
        tabWarning:document.querySelector('#testcase-tab-6').dataset.stderrWarning,
        caseWarning:document.querySelector('.case').dataset.stderrWarning,
        text:document.querySelector('.result-verdict').textContent,
        ordinary:getComputedStyle(document.querySelector('#testcase-tab-1 .testcase-dot')).backgroundColor,
        diagnostic:getComputedStyle(document.querySelector('#testcase-tab-6 .testcase-dot')).backgroundColor,
    }))()`);
    assert.equal(acceptedStderr.tabVerdict, 'AC');
    assert.equal(acceptedStderr.caseVerdict, 'AC');
    assert.equal(acceptedStderr.tabWarning, 'true');
    assert.equal(acceptedStderr.caseWarning, 'true');
    assert.equal(acceptedStderr.text, 'AC');
    assert.notEqual(acceptedStderr.ordinary, acceptedStderr.diagnostic);
    await evaluate(`(async()=>{document.querySelector('#testcase-tab-2').click();await wait();})()`);
    // Keyboard switching remains available; judging follows the next active testcase.
    await evaluate(`(async () => {
        document.querySelector('#testcase-tab-2').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
        await wait();
    })()`);
    assert.equal(await evaluate(`document.activeElement.id`), 'testcase-tab-3');
    assert.equal(
        await evaluate(`getComputedStyle(document.activeElement).outlineStyle`),
        'none',
    );
    assert.equal(
        await evaluate(`document.querySelector('.input-textarea').value`),
        '3 4',
    );
    await evaluate(
        `post({command:'local-run-state',state:{phase:'running',runId:'unselected',srcPath:problem.srcPath,caseId:9,pendingCaseIds:[10,11]}})`,
    );
    assert.equal(
        await evaluate(
            `document.querySelector('#testcase-tab-9').dataset.verdict`,
        ),
        'RUNNING',
    );
    assert.equal(
        await evaluate(
            `document.querySelector('[role=tab][aria-selected=true]').id`,
        ),
        'testcase-tab-9',
    );
    assert.equal(await evaluate(`document.querySelector('#testcase-tab-10').dataset.verdict`), 'WAITING');
    for (const theme of ['vscode-dark', 'vscode-light']) {
        await evaluate(`document.body.className=${JSON.stringify(theme)}`);
        const colors = await evaluate(`[9,10,12].map(id=>getComputedStyle(document.querySelector('#testcase-tab-'+id+' .testcase-dot')).backgroundColor)`);
        assert.equal(new Set(colors).size, 3, `Running/Waiting/untested colors: ${theme}`);
    }
    await evaluate(`document.body.className='vscode-dark'`);
    const numbered = await evaluate(`[...document.querySelectorAll('.testcase-dot')].map(el=>el.textContent)`);
    assert.deepEqual(numbered, [...Array.from({length:24}, (_,i)=>String(i+1)), '']);
    assert.equal(await evaluate(`document.querySelectorAll('.testcase-add svg').length`), 1);
    // Arrows work from the run button and blank panel space; text fields retain their caret.
    await evaluate(`(async()=>{
        const button=document.querySelector('.main-btn');button.focus();
        button.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));await wait();
    })()`);
    assert.equal(await evaluate(`document.querySelector('[role=tab][aria-selected=true]').id`), 'testcase-tab-10');
    assert.equal(await evaluate(`document.querySelector('.case').dataset.verdict`), 'WAITING');
    assert.equal(await evaluate(`document.querySelector('.running-text').textContent`), '等待中');
    await evaluate(`(async()=>{
        const field=document.querySelector('.input-textarea');field.focus();field.setSelectionRange(1,1);
        field.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));await wait();
    })()`);
    assert.equal(await evaluate(`document.querySelector('[role=tab][aria-selected=true]').id`), 'testcase-tab-10');
    await evaluate(`(async()=>{
        document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));await wait();
    })()`);
    assert.equal(await evaluate(`document.querySelector('[role=tab][aria-selected=true]').id`), 'testcase-tab-9');
    await evaluate(`post({command:'local-run-state',state:{phase:'idle'}})`);
    // Save the production view for visual inspection.
    await evaluate(`document.fonts.ready`);
    await evaluate(
        `(async () => {document.activeElement.blur();document.querySelector('#testcase-tab-2').click();await wait();})()`,
    );
    assert.equal(await evaluate(`document.querySelector('.exec-memory').textContent`), '5 MB');
    const metrics = await evaluate(`(() => {
        const styles = ['.exec-time','.exec-memory'].map(selector=>getComputedStyle(document.querySelector(selector)));
        return styles.map(s=>[s.backgroundColor,s.borderRadius,s.fontFamily,s.fontSize,s.lineHeight,s.padding]);
    })()`);
    assert.deepEqual(metrics[0], metrics[1]);
    const screenshot = await send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: 0, y: 0, width: 320, height: 720, scale: 1 },
    });
    fs.mkdirSync(path.join(root, '..', '..', '.cph'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '..', '..', '.cph', 'testcase-ui-dark.png'),
        Buffer.from(screenshot.data, 'base64'),
    );
    await evaluate(
        `document.body.className='vscode-light';document.body.style.background='#fff';document.body.style.color='#333';document.body.style.setProperty('--vscode-foreground','#333');document.body.style.setProperty('--vscode-input-foreground','#333');document.body.style.setProperty('--vscode-input-background','#fff')`,
    );
    const lightColors = await evaluate(
        `[...document.querySelectorAll('.testcase-dot')].slice(0,6).map(t=>getComputedStyle(t).backgroundColor)`,
    );
    assert.equal(new Set(lightColors).size, 6);
    const lightScreenshot = await send('Page.captureScreenshot', {
        format: 'png',
        clip: { x: 0, y: 0, width: 320, height: 720, scale: 1 },
    });
    fs.writeFileSync(
        path.join(root, '..', '..', '.cph', 'testcase-ui-light.png'),
        Buffer.from(lightScreenshot.data, 'base64'),
    );
    // Checker failure reaches both the selector and the selected case.
    await evaluate(`(async () => {
        await post({command:'local-run-state',state:{phase:'running',runId:'checker-fail',srcPath:problem.srcPath,caseId:6}});
        await post({command:'run-single-result',runId:'checker-fail',problem,result:{
            id:6,pass:null,checkerVerdict:'ERR',checkerError:'预期输出的第 1 项不是有限实数。',
            code:0,signal:null,stdout:'1',stderr:'',time:12,timeOut:false
        }});
        await post({command:'local-run-state',state:{phase:'idle'}});
        document.querySelector('#testcase-tab-6').click(); await wait();
    })()`);
    assert.equal(await evaluate(`document.querySelector('#testcase-tab-6').dataset.verdict`), 'ERR');
    assert.match(await evaluate(`document.querySelector('#testcase-tab-6').title`), /判题失败 ERR/);
    assert.equal(await evaluate(`document.querySelector('.case').dataset.verdict`), 'ERR');
    assert.match(await evaluate(`document.querySelector('[role=alert]').textContent`), /预期输出/);
    await evaluate(`(async () => {
        await post({command:'local-run-state',state:{phase:'running',runId:'crash-detail',srcPath:problem.srcPath,caseId:7}});
        await post({command:'run-single-result',runId:'crash-detail',problem,result:{
            id:7,pass:false,code:3221225477,signal:null,stdout:'before crash',stderr:'',time:12,timeOut:false,
            exitDescription:'内存访问冲突（访问了无效或无权限的地址）'
        }});
        await post({command:'local-run-state',state:{phase:'idle'}});
        document.querySelector('#testcase-tab-7').click(); await wait();
    })()`);
    const crashDetail = await evaluate(`document.querySelector('.runtime-failure-details').textContent`);
    assert.match(crashDetail, /内存访问冲突/);
    assert.match(crashDetail, /3221225477 \(0xC0000005\)/);
    await evaluate(`(async () => {
        await post({command:'local-run-state',state:{phase:'running',runId:'launch-detail',srcPath:problem.srcPath,caseId:7}});
        await post({command:'run-single-result',runId:'launch-detail',problem,result:{
            id:7,pass:false,code:null,signal:null,stdout:'',stderr:'',time:0,timeOut:false,
            error:'无法启动程序（Windows 错误 2）'
        }});
        await post({command:'local-run-state',state:{phase:'idle'}});
        document.querySelector('#testcase-tab-7').click(); await wait();
    })()`);
    const launchDetail = await evaluate(`document.querySelector('.runtime-failure-details').textContent`);
    assert.match(launchDetail, /Windows 错误 2/);
    assert.doesNotMatch(launchDetail, /退出码/);
    const navigation = await evaluate(`(async () => {
        const history=[];
        for (const runId of ['follow-failure','follow-passed']) {
            const selected=[];
            for (const id of [1,2,3]) {
                await post({command:'local-run-state',state:{phase:'running',runId,srcPath:problem.srcPath,caseId:id}});
                selected.push(document.querySelector('[role=tab][aria-selected=true]').id);
                const failed=runId==='follow-failure' && id===2;
                await post({command:'run-single-result',runId,problem,result:{
                    id,pass:!failed,timeOut:failed,code:failed?null:0,signal:failed?'SIGTERM':null,
                    stdout:String(id),stderr:'',time:12
                }});
            }
            await post({command:'local-run-state',state:{phase:'idle'}});
            selected.push(document.querySelector('[role=tab][aria-selected=true]').id);
            history.push(selected);
        }
        await post({command:'source-changed',srcPath:problem.srcPath});
        return {history,verdictAfterEdit:document.querySelector('.case').dataset.verdict,
            codeModified:document.querySelector('.code-modified-note')?.textContent,
            hasRetestText:document.body.textContent.includes('待重测')};
    })()`);
    assert.deepEqual(navigation.history, [
        ['testcase-tab-1','testcase-tab-2','testcase-tab-2','testcase-tab-2'],
        ['testcase-tab-1','testcase-tab-2','testcase-tab-3','testcase-tab-3'],
    ]);
    assert.equal(navigation.verdictAfterEdit, 'AC');
    assert.equal(navigation.codeModified, '代码已修改');
    assert.equal(navigation.hasRetestText, false);
    const edits = await evaluate(`(async () => {
        const summary=()=>({verdict:document.querySelector('.case').dataset.verdict,
            output:document.querySelector('.received-textarea').value,
            time:document.querySelector('.exec-time')?.textContent,
            memory:document.querySelector('.exec-memory')?.textContent});
        const edit=async(selector,value)=>{
            const field=document.querySelector(selector);
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,value);
            field.dispatchEvent(new Event('input',{bubbles:true}));await wait();
        };
        const before=summary();
        await edit('.expected-textarea','manual expected');
        const afterExpected=summary();
        await edit('.input-textarea','manual input');
        return {before,afterExpected,afterInput:summary(),
            expected:document.querySelector('.expected-textarea').value,
            selectedVerdict:document.querySelector('[role=tab][aria-selected=true]').dataset.verdict,
            otherVerdict:document.querySelector('#testcase-tab-1').dataset.verdict,
            overflow:document.documentElement.scrollWidth>innerWidth};
    })()`);
    assert.deepEqual(edits.afterExpected, edits.before);
    assert.equal(edits.afterInput.output, edits.before.output);
    assert.equal(edits.afterInput.time, undefined);
    assert.equal(edits.afterInput.memory, undefined);
    assert.equal(edits.expected, 'manual expected');
    assert.equal(edits.selectedVerdict, 'UNTESTED');
    assert.equal(edits.otherVerdict, 'AC');
    assert.equal(edits.overflow, false);
    await evaluate(`(async()=>{document.querySelector('.testcase-add').click();await wait();})()`);
    assert.equal(await evaluate(`document.querySelectorAll('[role=tab]').length`), 25);
    assert.equal(await evaluate(`document.querySelector('[role=tab][aria-selected=true] .testcase-dot').textContent`), '25');
    assert.equal(await evaluate(`document.activeElement.classList.contains('input-textarea')`), true);
    assert.equal(await evaluate(`document.querySelectorAll('.testcase-add').length`), 1);
    // The per-problem local limit follows settings until edited, persists on blur,
    // and is included in run requests. Numeric-field arrows keep editing the value.
    await send('Emulation.setDeviceMetricsOverride', {
        width: 720, height: 720, deviceScaleFactor: 1, mobile: false,
    });
    await evaluate(`(async()=>{
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',defaultTimeLimitMs:4500}});
        const field=document.querySelector('.local-time-limit input');field.focus();
        window.setLimit=value=>{
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,value);
            field.dispatchEvent(new Event('input',{bubbles:true}));
        };
        setLimit('0.75');await wait();
    })()`);
    assert.equal(await evaluate(`document.querySelector('.local-time-limit input').value`), '0.75');
    await evaluate(`(async()=>{document.querySelector('.local-time-limit input').blur();await wait();})()`);
    assert.equal(await evaluate(`sent.filter(m=>m.command==='save').at(-1).problem.localTimeLimitMs`), 750);
    const beforeArrow = await evaluate(`document.querySelector('[role=tab][aria-selected=true]').id`);
    await evaluate(`document.querySelector('.local-time-limit input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))`);
    assert.equal(await evaluate(`document.querySelector('[role=tab][aria-selected=true]').id`), beforeArrow);
    await evaluate(`(async()=>{document.querySelector('.main-btn').click();await wait();})()`);
    assert.equal(await evaluate(`sent.filter(m=>m.command==='run-all-and-save').at(-1).problem.localTimeLimitMs`), 750);
    await evaluate(`post({command:'output-view-settings',settings:{outputLayout:'sideBySide',defaultTimeLimitMs:6000}})`);
    assert.equal(await evaluate(`document.querySelector('.local-time-limit input').value`), '0.75');
    await evaluate(`(async()=>{const field=document.querySelector('.local-time-limit input');field.focus();setLimit('');await wait();field.blur();await wait();})()`);
    assert.equal(await evaluate(`document.querySelector('.local-time-limit input').value`), '6');
    await evaluate(`(async()=>{
        document.querySelector('.checker-picker-trigger').click();await wait();
        [...document.querySelectorAll('.checker-picker-option')].find(e=>e.querySelector('strong').textContent==='wcmp').click();await wait();
    })()`);
    assert.equal(await evaluate(`document.querySelector('.checker-picker-trigger-text').textContent`), 'wcmp');
    await evaluate(`(async()=>{
        document.querySelector('.checker-picker-trigger').click();await wait();
    })()`);
    const popup = await evaluate(`(()=>{const r=document.querySelector('.checker-picker-popover').getBoundingClientRect();return {left:r.left,right:r.right,width:innerWidth}})()`);
    assert.ok(popup.left>=0 && popup.right<=popup.width, JSON.stringify(popup));
    await evaluate(`(async()=>{document.querySelectorAll('.checker-picker-option')[8].click();await wait();})()`);
    assert.equal(await evaluate(`document.querySelector('.checker-picker-trigger-text').textContent`), '自定义');
    assert.equal(await evaluate(`document.querySelector('.checker-picker-popover').contains(document.querySelector('.checker-path-input'))`), true);

    // A long title stays on one line; visible controls retain their minimum widths.
    await evaluate(`(async()=>{
        const longName='很长的题目名 LongProblemNameWithoutSpaces'.repeat(30);
        await post({command:'new-problem',problem:{...problem,name:longName}});
    })()`);
    let previousHidden = 0;
    for (const width of [720, 400, 300, 200, 100]) {
        await send('Emulation.setDeviceMetricsOverride', {
            width, height: 720, deviceScaleFactor: 1, mobile: false,
        });
        await evaluate(`wait()`);
        const layout = await evaluate(`(()=>{
            const row=document.querySelector('.meta');
            const title=document.querySelector('.problem-name');
            const link=title.querySelector('a');
            const controls=['.local-time-limit','.pass-rate','.checker-picker'].map(selector=>{
                const element=row.querySelector(selector),style=getComputedStyle(element);
                return {visible:style.visibility!=='hidden',width:element.getBoundingClientRect().width,min:parseFloat(style.minWidth)};
            });
            return {hidden:Number(row.dataset.hiddenControls),controls,
                available:row.clientWidth-20,titleWidth:title.getBoundingClientRect().width,
                titleHeight:title.getBoundingClientRect().height,ellipsis:getComputedStyle(link).textOverflow,
                tooltip:link.title===link.textContent,overflow:row.scrollWidth>row.clientWidth};
        })()`);
        assert.ok(layout.hidden>=previousHidden,JSON.stringify(layout));
        assert.deepEqual(layout.controls.map(c=>c.visible),[0,1,2].map(i=>i<3-layout.hidden));
        for(const control of layout.controls) if(control.visible) assert.ok(control.width>=control.min);
        assert.ok(layout.titleWidth>=Math.min(120,layout.available)-1,JSON.stringify(layout));
        assert.ok(layout.titleHeight<=26,JSON.stringify(layout));
        assert.equal(layout.ellipsis,'ellipsis');
        assert.equal(layout.tooltip,true);
        assert.equal(layout.overflow,false,JSON.stringify(layout));
        previousHidden=layout.hidden;
    }

    const switching = await evaluate(`(async()=>{
        const a={...problem,srcPath:'C:/offline/switch-a.cpp',customCheckerPath:'builtin:trimcmp',
            localTimeLimitMs:1000,tests:[{id:1,input:'A',output:'1'}]};
        const b={...a,srcPath:'C:/offline/switch-b.cpp',customCheckerPath:'builtin:rcmp6',localTimeLimitMs:2000};
        await post({command:'new-problem',problem:a});
        await post({command:'source-changed',srcPath:a.srcPath});
        const untestedNote=Boolean(document.querySelector('.code-modified-note'));
        await post({command:'local-run-state',state:{phase:'running',runId:'background-switch',srcPath:a.srcPath,caseId:1}});
        await post({command:'new-problem',problem:b});
        await post({command:'source-changed',srcPath:a.srcPath});
        await post({command:'run-single-result',runId:'background-switch',problem:a,
            result:{id:1,code:0,signal:null,stdout:'A output',stderr:'A diagnostic',time:37,peakMemoryBytes:5242880,timeOut:false,pass:false}});
        await post({command:'local-run-state',state:{phase:'idle'}});
        const bVerdict=document.querySelector('#testcase-tab-1').dataset.verdict;
        await post({command:'new-problem',problem:undefined});
        await post({command:'new-problem',problem:a});
        return {untestedNote,bVerdict,aVerdict:document.querySelector('.case').dataset.verdict,
            output:document.querySelector('.received-textarea').value,
            stderr:document.querySelector('.stderror-textarea').value,
            time:document.querySelector('.exec-time').textContent,
            modified:Boolean(document.querySelector('.code-modified-note'))};
    })()`);
    assert.deepEqual(switching,{untestedNote:false,bVerdict:'UNTESTED',aVerdict:'WA',
        output:'A output',stderr:'A diagnostic',time:'37 ms',modified:true});
    assert.equal(await evaluate(`(async()=>{
        document.querySelector('.submit-btn').click();await wait();
        await post({command:'submission-status',event:{protocolVersion:1,jobId:'submitted-ui',sequence:1,
            state:'submitted',submissionId:'123',timestamp:new Date().toISOString()},history:[]});
        return document.body.textContent.includes('正在等待浏览器后端自动连接');
    })()`),false);
};
