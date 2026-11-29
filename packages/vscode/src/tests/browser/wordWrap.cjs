const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({send, evaluate, root}) => {
    const viewport = async width => {
        await send('Emulation.setDeviceMetricsOverride', {
            width, height: 1000, deviceScaleFactor: 1, mobile: false,
        });
        await evaluate('wait()');
    };
    const geometry = () => evaluate(`(() => Object.fromEntries(
        ['input','expected','received','stderror'].map(name => {
            const field=document.querySelector('.'+name+'-textarea');
            if(!field)return [name,null];
            return [name,{height:field.clientHeight,width:field.clientWidth,
                scrollWidth:field.scrollWidth,overflow:getComputedStyle(field).overflowY,
                value:field.value,wrap:field.wrap}];
        })))()`);
    await viewport(720);
    await evaluate(`(async()=>{
        window.problem={name:'Wrapping fixture',url:'',group:'',srcPath:'C:/fixture/wrapping.cpp',
            interactive:false,memoryLimit:256,timeLimit:1000,
            tests:[{id:1,input:'1234567890'.repeat(24),output:'abcdefghij'.repeat(18)}]};
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide'}});
        await post({command:'new-problem',problem});
        await post({command:'local-run-state',state:{phase:'running',runId:'wrap',srcPath:problem.srcPath,caseId:1}});
        await post({command:'run-single-result',runId:'wrap',problem,result:{id:1,pass:false,code:1,
            signal:null,time:1,timeOut:false,stdout:'中文ABCD'.repeat(20),stderr:'diagnostic'.repeat(30)}});
        await post({command:'local-run-state',state:{phase:'idle'}});
    })()`);
    const wide = await geometry();
    await viewport(320);
    const narrow = await geometry();
    for (const name of Object.keys(narrow)) {
        assert.equal(narrow[name].wrap, 'soft');
        assert.ok(narrow[name].scrollWidth <= narrow[name].width + 1, JSON.stringify({name,field:narrow[name]}));
        assert.ok(narrow[name].height > wide[name].height + 10, JSON.stringify({name,wide:wide[name],narrow:narrow[name]}));
        assert.equal(narrow[name].value, wide[name].value);
        assert.equal(narrow[name].value.includes('\n'), false);
    }
    const image = await send('Page.captureScreenshot', {format:'png'});
    fs.writeFileSync(path.resolve(root,'../../.cph/word-wrap-narrow.png'),Buffer.from(image.data,'base64'));
    await viewport(960);
    const expanded = await geometry();
    for (const name of Object.keys(expanded))
        assert.ok(expanded[name].height < narrow[name].height - 10, JSON.stringify({name,expanded:expanded[name],narrow:narrow[name]}));

    // A layout change also changes field widths without a window resize.
    await viewport(320);
    await evaluate(`post({command:'output-view-settings',settings:{outputLayout:'stacked'}})`);
    const stacked = await geometry();
    assert.ok(stacked.expected.height < narrow.expected.height - 10);
    await evaluate(`(async()=>{
        const field=document.querySelector('.input-textarea');field.focus();
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'small');
        field.dispatchEvent(new Event('input',{bubbles:true}));field.blur();
        window.dispatchEvent(new Event('blur'));await wait();
    })()`);
    const edited = await geometry();
    assert.equal(edited.input.value,'small');
    assert.ok(edited.input.height < 40);
    assert.equal(edited.input.overflow,'hidden');

    // Group backgrounds must occupy the same visual rows as the native editor.
    await evaluate(`(async()=>{
        const input='2\\n'+'1234567890'.repeat(20)+'\\n7\\n8';
        problem={...problem,tests:[{id:1,input,output:'',sampleGroups:{input:{text:input,groups:[0,1,2,2]}}}]};
        await post({command:'new-problem',problem});
    })()`);
    const groupGeometry = () => evaluate(`(()=>{
        const field=document.querySelector('.input-textarea'),style=getComputedStyle(field);
        return {background:parseFloat(style.backgroundSize.split(' ')[1]),
            content:field.scrollHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom),
            value:field.value};
    })()`);
    const groupedNarrow = await groupGeometry();
    assert.ok(Math.abs(groupedNarrow.background-groupedNarrow.content)<1.1,JSON.stringify(groupedNarrow));
    await viewport(720);
    const groupedWide = await groupGeometry();
    assert.ok(Math.abs(groupedWide.background-groupedWide.content)<1.1,JSON.stringify(groupedWide));
    assert.ok(groupedNarrow.background>groupedWide.background+10,JSON.stringify({groupedNarrow,groupedWide}));
    assert.equal(groupedNarrow.value,groupedWide.value);
    console.log('Responsive wrapping: all fields, resizing, edits, raw values and group backgrounds passed.');
};
