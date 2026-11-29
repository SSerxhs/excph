const assert = require('node:assert/strict');

module.exports = async ({ evaluate }) => {
    const fallback = await evaluate(`(async()=>{
        await post({command:'new-problem',problem:undefined});
        return {text:document.querySelector('.fallback').textContent,
            buttons:document.querySelectorAll('.fallback .btn').length};
    })()`);
    assert.equal(fallback.buttons, 1);
    assert.match(fallback.text, /创建题目/);
    assert.doesNotMatch(fallback.text, /添加浏览器中的当前题目/);
    const result = await evaluate(`(async () => {
        window.problem={name:'Run guard',url:'',group:'',srcPath:'C:/fixture/run-guard.cpp',
            interactive:false,memoryLimit:256,timeLimit:1000,tests:[{id:1,input:'',output:''}]};
        await post({command:'new-problem',problem});
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',runProfiles:[{id:1,name:'运行'}]}});
        const button=()=>document.querySelector('.main-btn');
        const count=command=>sent.filter(message=>message.command===command).length;
        const before=count('run-all-and-save');
        button().click();button().click();await wait();
        const doubleClickRequests=count('run-all-and-save')-before;
        const initialLocked=button().disabled;
        await post({command:'local-run-state',state:{phase:'compiling',runId:'fast',srcPath:problem.srcPath}});
        await post({command:'local-run-state',state:{phase:'idle'}});
        const finishedUnlocked=!button().disabled;
        button().click();await wait();
        const immediateRerunRequests=count('run-all-and-save')-before;
        await post({command:'local-run-state',state:{phase:'running',runId:'stop',srcPath:problem.srcPath,caseId:1}});
        await new Promise(resolve=>setTimeout(resolve,550));
        const stoppingUnlocked=!button().disabled;
        const cancels=count('cancel-local-run');
        button().click();button().click();await wait();
        const stopRequests=count('cancel-local-run')-cancels;
        await post({command:'local-run-state',state:{phase:'idle'}});
        const stopFinishedUnlocked=!button().disabled;
        button().click();await wait();
        const afterStopRequests=count('run-all-and-save')-before;
        await post({command:'local-run-state',state:{phase:'idle'}});
        return {doubleClickRequests,initialLocked,finishedUnlocked,immediateRerunRequests,
            stoppingUnlocked,stopRequests,stopFinishedUnlocked,afterStopRequests};
    })()`);
    assert.deepEqual(result, {
        doubleClickRequests: 1,
        initialLocked: true,
        finishedUnlocked: true,
        immediateRerunRequests: 2,
        stoppingUnlocked: true,
        stopRequests: 1,
        stopFinishedUnlocked: true,
        afterStopRequests: 3,
    });
    const profiles = await evaluate(`(async()=>{
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',runProfiles:[{id:1,name:'调试'},{id:2,name:'优化'}]}});
        document.querySelector('.actions [data-run-profile="2"]').click();await wait();
        const second=sent.filter(x=>x.command==='run-all-and-save').at(-1).runProfile;
        await post({command:'local-run-state',state:{phase:'compiling',runId:'profile2',srcPath:problem.srcPath,runProfile:2}});
        const blockedFirst=document.querySelector('.actions [data-run-profile="1"]').disabled;
        await post({command:'local-run-state',state:{phase:'idle'}});
        document.querySelector('.actions [data-run-profile="1"]').click();await wait();
        const first=sent.filter(x=>x.command==='run-all-and-save').at(-1).runProfile;
        await post({command:'local-run-state',state:{phase:'idle'}});
        return {first,second,blockedFirst};
    })()`);
    assert.deepEqual(profiles,{first:1,second:2,blockedFirst:true});
    const singleProfiles = await evaluate(`(async()=>{
        const one=()=>document.querySelector('.case-run-btn[data-run-profile="1"]');
        const two=()=>document.querySelector('.case-run-btn[data-run-profile="2"]');
        const beforeSingle=sent.filter(x=>x.command==='run-single-and-save').length;
        two().click();two().click();await wait();
        const requests=sent.filter(x=>x.command==='run-single-and-save');
        const doubleClickRequests=requests.length-beforeSingle;
        const second=requests.at(-1).runProfile;
        await post({command:'local-run-state',state:{phase:'running',runId:'single-two',srcPath:problem.srcPath,caseId:1,runProfile:2}});
        await new Promise(resolve=>setTimeout(resolve,550));
        const blockedFirst=one().disabled;
        const stopTitle=two().title;
        const beforeCancel=sent.filter(x=>x.command==='cancel-local-run').length;
        two().click();two().click();await wait();
        const stopRequests=sent.filter(x=>x.command==='cancel-local-run').length-beforeCancel;
        const stopLocked=two().disabled;
        await post({command:'local-run-state',state:{phase:'idle'}});
        one().click();await wait();
        const first=sent.filter(x=>x.command==='run-single-and-save').at(-1).runProfile;
        await post({command:'local-run-state',state:{phase:'idle'}});
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',runProfiles:[{id:1,name:'运行'}]}});
        return {first,second,doubleClickRequests,blockedFirst,stopTitle,stopRequests,stopLocked,
            allCount:document.querySelectorAll('.actions .main-btn').length,
            singleCount:document.querySelectorAll('.case-run-btn').length};
    })()`);
    assert.deepEqual(singleProfiles,{first:1,second:2,doubleClickRequests:1,blockedFirst:true,stopTitle:'停止优化',stopRequests:1,stopLocked:true,allCount:1,singleCount:1});
    for (const mode of ['all', 'single']) {
        const disabledDuringRun = await evaluate(`(async()=>{
            const all=()=>document.querySelector('.actions [data-run-profile="2"]');
            const single=()=>document.querySelector('.case-run-btn[data-run-profile="2"]');
            const runId='disabled-${mode}';
            await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',runProfiles:[{id:1,name:'调试'},{id:2,name:'优化'}]}});
            ${mode === 'all' ? 'all' : 'single'}().click();await wait();
            await post({command:'local-run-state',state:{phase:'compiling',runId,srcPath:problem.srcPath,runProfile:2}});
            await post({command:'output-view-settings',settings:{outputLayout:'sideBySide',runProfiles:[{id:1,name:'调试'}]}});
            await new Promise(resolve=>setTimeout(resolve,550));
            const compilingStop=all()?.title;
            const compilingStopEnabled=!all()?.disabled;
            await post({command:'local-run-state',state:{phase:'running',runId,srcPath:problem.srcPath,caseId:1,runProfile:2}});
            const allStop=all()?.title;
            const singleStop=single()?.title;
            const allStopEnabled=!all()?.disabled;
            const singleStopEnabled=!single()?.disabled;
            const beforeCancel=sent.filter(x=>x.command==='cancel-local-run').length;
            ${mode === 'all' ? 'all' : 'single'}().click();
            ${mode === 'all' ? 'all' : 'single'}().click();await wait();
            const cancels=sent.filter(x=>x.command==='cancel-local-run').slice(beforeCancel);
            await post({command:'local-run-state',state:{phase:'cancelling',runId,srcPath:problem.srcPath,caseId:1,runProfile:2}});
            const cancellingDisabled=all()?.disabled && single()?.disabled;
            await post({command:'local-run-state',state:{phase:'idle'}});
            return {compilingStop,compilingStopEnabled,allStop,singleStop,allStopEnabled,singleStopEnabled,
                cancelRunIds:cancels.map(x=>x.runId),cancellingDisabled,
                secondAllRemoved:all()===null,secondSingleRemoved:single()===null,
                allCount:document.querySelectorAll('.actions .main-btn').length,
                singleCount:document.querySelectorAll('.case-run-btn').length};
        })()`);
        assert.deepEqual(disabledDuringRun,{
            compilingStop:'停止优化',compilingStopEnabled:true,
            allStop:'停止优化',singleStop:'停止优化',allStopEnabled:true,singleStopEnabled:true,
            cancelRunIds:[`disabled-${mode}`],cancellingDisabled:true,
            secondAllRemoved:true,secondSingleRemoved:true,allCount:1,singleCount:1,
        });
    }
    const icons = await evaluate(`(async()=>{
        const failedFont=document.createElement('style');
        failedFont.textContent='.codicon {font-family:missing-icon-font !important}';
        document.head.append(failedFont);
        const read=()=>['.actions .main-btn','.case-run-btn'].map(selector=>{
            const button=document.querySelector(selector),icon=button.querySelector('svg.run-action-icon');
            const box=icon?.getBoundingClientRect();
            return {action:icon?.dataset.runAction,width:box?.width,height:box?.height,
                glyphs:button.querySelectorAll('.codicon').length,
                visible:!!icon&&getComputedStyle(icon).display!=='none'&&getComputedStyle(icon).visibility==='visible'};
        });
        const run=read();
        await post({command:'local-run-state',state:{phase:'running',runId:'icon-font-failure',srcPath:problem.srcPath,caseId:1,runProfile:1}});
        const stop=read();
        await post({command:'local-run-state',state:{phase:'idle'}});
        failedFont.remove();
        return {run,stop};
    })()`);
    const icon = (action) => ({ action, width: 16, height: 16, glyphs: 0, visible: true });
    assert.deepEqual(icons, { run: [icon('run'), icon('run')], stop: [icon('stop'), icon('stop')] });
};
