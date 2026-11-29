const assert = require('node:assert/strict');

module.exports = async ({ evaluate, send }) => {
    await send('Emulation.setDeviceMetricsOverride', {
        width: 320,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
    });
    const paths = await evaluate(`(async()=>{
        await post({command:'local-run-state',state:{phase:'idle'}});
        await post({command:'output-view-settings',settings:{outputLayout:'sideBySide'}});
        window.problem={name:'File testcase fixture',url:'',group:'',srcPath:'C:/fixture/file-cases.cpp',
            interactive:false,memoryLimit:256,timeLimit:1000,tests:[{id:1,input:'hidden input '.repeat(500000),output:'hidden expected '.repeat(500000),storage:'file',
                inputFile:'C:/fixture/cache/long-folder-for-responsive-paths/sample.in',
                outputFile:'C:/fixture/cache/long-folder-for-responsive-paths/sample.out'}]};
        await post({command:'new-problem',problem});
        await post({command:'local-run-state',state:{phase:'running',runId:'file-paths',srcPath:problem.srcPath,caseId:1}});
        await post({command:'run-single-result',runId:'file-paths',problem,result:{id:1,code:0,signal:null,
            stdout:'hidden actual contents'.repeat(500000),stdoutFile:'C:/fixture/runs/long-folder-for-responsive-paths/actual.out',
            stderr:'hidden stderr contents'.repeat(500000),pass:false,time:1,timeOut:false,checkerId:'wcmp',
            expectedOutput:'hidden expected contents'.repeat(500000),failureLocation:'第 12 行不同。'}});
        await post({command:'local-run-state',state:{phase:'idle'}});
        const fields=['.input-textarea','.expected-textarea','.received-textarea'].map(selector=>document.querySelector(selector));
        const values=fields.map(field=>field.value),readonly=fields.every(field=>field.readOnly);
        const hidden=!document.body.textContent.includes('hidden actual contents') &&
            !document.body.textContent.includes('hidden expected contents') && !document.body.textContent.includes('hidden stderr contents');
        const persistedCase=persisted.judgeViews[problem.srcPath].cases[0];
        const retainedText=JSON.stringify(persistedCase).length;
        const location=document.querySelector('.file-failure-location')?.textContent;
        const verdict=document.querySelector('.case').dataset.verdict;
        const set=!!document.querySelector('.expectedoutput'),marks=document.querySelectorAll('mark').length;
        const overflow=document.documentElement.scrollWidth>innerWidth;
        const before=sent.length;
        document.querySelectorAll('.data-file-open').forEach(button=>button.click());await wait();
        const opened=sent.slice(before).filter(message=>message.command==='open-file').map(message=>message.path);
        document.querySelector('.received-textarea').closest('.textarea-container').querySelector('.clipboard').click();await wait();
        const copiedOutput=copied;
        // Even injected native input events must not turn visible paths into testcase contents.
        for(const field of fields.slice(0,2)){
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'attempted replacement');
            field.dispatchEvent(new Event('input',{bubbles:true}));await wait();
        }
        document.querySelector('.case-run-btn').click();await wait();
        const run=sent.filter(message=>message.command==='run-single-and-save').at(-1);
        await post({command:'local-run-state',state:{phase:'idle'}});
        document.querySelector('.import-testcases').click();await wait();
        document.querySelector('.import-data-files').click();await wait();
        const imported=sent.filter(message=>message.command==='import-testcase-files').at(-1);
        return {values,readonly,hidden,verdict,set,marks,overflow,opened,copiedOutput,retainedText,location,
            runTest:run.problem.tests[0],importTest:imported.problem.tests[0]};
    })()`);
    const testcase = {
        id: 1,
        input: '',
        output: '',
        storage: 'file',
        inputFile: 'C:/fixture/cache/long-folder-for-responsive-paths/sample.in',
        outputFile: 'C:/fixture/cache/long-folder-for-responsive-paths/sample.out',
    };
    assert.deepEqual(paths.values, [
        testcase.inputFile,
        testcase.outputFile,
        'C:/fixture/runs/long-folder-for-responsive-paths/actual.out',
    ]);
    assert.equal(paths.readonly, true);
    assert.equal(paths.hidden, true);
    assert.ok(paths.retainedText < 2048, 'File state must discard imported data and process diagnostics');
    assert.equal(paths.location, '第 12 行不同。');
    assert.equal(paths.verdict, 'WA');
    assert.equal(paths.set, false);
    assert.equal(paths.marks, 0);
    assert.equal(paths.overflow, false);
    assert.deepEqual(paths.opened, paths.values);
    assert.equal(paths.copiedOutput, paths.values[2]);
    assert.deepEqual(paths.runTest, testcase);
    assert.deepEqual(paths.importTest, testcase);

    const diagnostics = await evaluate(`(async()=>{
        window.problem={...problem,customCheckerPath:'C:/fixture/checker.py'};
        await post({command:'new-problem',problem});
        await post({command:'local-run-state',state:{phase:'running',runId:'file-checker',srcPath:problem.srcPath,caseId:1}});
        await post({command:'run-single-result',runId:'file-checker',problem,result:{id:1,code:0,signal:null,
            stdout:'hidden checker output',stdoutFile:'C:/fixture/runs/checker.out',stderr:'',pass:null,time:1,timeOut:false,
            checkerVerdict:'ERR',checkerError:'hidden comparison diagnostic'}});
        await post({command:'local-run-state',state:{phase:'idle'}});
        const discarded=()=>sent.filter(message=>message.command==='discard-output-files').flatMap(message=>message.paths);
        const failed={verdict:document.querySelector('.case').dataset.verdict,
            expected:document.querySelector('.expected-textarea').value,
            diagnostic:document.body.textContent.includes('hidden comparison diagnostic'),
            alerts:document.querySelectorAll('.case [role=alert]').length};
        // Refreshing a file path clears its judgement but keeps the prior output file available.
        window.problem={...problem,tests:[{...problem.tests[0],inputFile:'C:/fixture/cache/next.in'}]};
        await post({command:'new-problem',problem});
        const prior={output:document.querySelector('.received-textarea').value,
            verdict:document.querySelector('.case').dataset.verdict??null,
            discarded:discarded().filter(path=>path==='C:/fixture/runs/checker.out')};
        await post({command:'local-run-state',state:{phase:'running',runId:'file-missing',srcPath:problem.srcPath,caseId:1}});
        const pending={output:document.querySelector('.received-textarea').value,
            openDisabled:document.querySelector('.received-textarea').closest('.textarea-container').querySelector('.data-file-open').disabled};
        await post({command:'run-single-result',runId:'file-missing',problem,result:{id:1,code:0,signal:null,
            stdout:'must not fall back to inline output',stderr:'',pass:true,time:1,timeOut:false}});
        await post({command:'local-run-state',state:{phase:'idle'}});
        const missing={output:document.querySelector('.received-textarea').value,
            placeholder:document.querySelector('.received-textarea').placeholder,
            verdict:document.querySelector('.case').dataset.verdict,
            openDisabled:document.querySelector('.received-textarea').closest('.textarea-container').querySelector('.data-file-open').disabled};
        return {failed,prior,pending,missing,discarded:discarded()};
    })()`);
    assert.deepEqual(diagnostics.failed, {
        verdict: 'ERR',
        expected: testcase.outputFile,
        diagnostic: false,
        alerts: 0,
    });
    assert.deepEqual(diagnostics.prior, { output: 'C:/fixture/runs/checker.out', verdict: null, discarded: [] });
    assert.deepEqual(diagnostics.pending, { output: '', openDisabled: true });
    assert.deepEqual(diagnostics.missing, {
        output: '', placeholder: '运行输出文件未就绪', verdict: 'AC', openDisabled: true,
    });
    assert.equal(diagnostics.discarded.includes(paths.values[2]), true);
    assert.equal(diagnostics.discarded.includes('C:/fixture/runs/checker.out'), true);
    assert.equal(diagnostics.discarded.includes(testcase.inputFile), false);
    assert.equal(diagnostics.discarded.includes(testcase.outputFile), false);

    const converted = await evaluate(`(async()=>{
        const original={...problem,srcPath:'C:/fixture/large-inline.cpp',customCheckerPath:undefined,
            tests:[{id:1,input:'1 '.repeat(35000),output:'1',storage:'inline'}]};
        window.problem=original;
        await post({command:'new-problem',problem});
        await post({command:'local-run-state',state:{phase:'compiling',runId:'large-inline',srcPath:problem.srcPath,caseId:1}});
        // The host persists oversized inline data and publishes its file snapshot before returning a result.
        window.problem={...original,tests:[{id:1,input:'',output:'',storage:'file',inputFile:'C:/fixture/cache/large.in',outputFile:'C:/fixture/cache/large.out'}]};
        await post({command:'new-problem',problem,onlineJudgeEnv:false});
        await post({command:'local-run-state',state:{phase:'running',runId:'large-inline',srcPath:problem.srcPath,caseId:1}});
        await post({command:'run-single-result',runId:'large-inline',problem,result:{id:1,code:0,signal:null,
            stdout:'',stdoutFile:'C:/fixture/runs/large.out',stderr:'',pass:true,time:1,timeOut:false}});
        await post({command:'local-run-state',state:{phase:'idle'}});
        const converted={verdict:document.querySelector('.case').dataset.verdict,
            input:document.querySelector('.input-textarea').value,
            output:document.querySelector('.received-textarea').value};
        const before=sent.filter(message=>message.command==='discard-output-files').length;
        const other={...problem,srcPath:'C:/fixture/other-file.cpp',tests:[{...problem.tests[0],id:2}]};
        await post({command:'new-problem',problem:other});
        const switchingDiscarded=sent.filter(message=>message.command==='discard-output-files').slice(before).flatMap(message=>message.paths);
        await post({command:'new-problem',problem});
        const restored=document.querySelector('.received-textarea').value;
        document.querySelector('.delete-testcase').click();await wait();
        const deleted=sent.filter(message=>message.command==='discard-output-files').slice(before).flatMap(message=>message.paths);
        return {converted,switchingDiscarded,restored,deleted};
    })()`);
    assert.deepEqual(converted.converted, {
        verdict: 'AC', input: 'C:/fixture/cache/large.in', output: 'C:/fixture/runs/large.out',
    });
    assert.deepEqual(converted.switchingDiscarded, []);
    assert.equal(converted.restored, 'C:/fixture/runs/large.out');
    assert.deepEqual(converted.deleted, ['C:/fixture/runs/large.out']);

    const ownership = await evaluate(`(async()=>{
        const before=sent.length;
        const discarded=()=>sent.slice(before).filter(message=>message.command==='discard-output-files').flatMap(message=>message.paths);
        const receive=(runId,snapshot,stdoutFile,extra={})=>post({command:'run-single-result',runId,problem:snapshot,
            result:{id:1,code:0,signal:null,stdout:'',stdoutFile,stderr:'',pass:true,time:1,timeOut:false,...extra}});
        const running=(runId,snapshot)=>post({command:'local-run-state',state:{phase:'running',runId,srcPath:snapshot.srcPath,caseId:1}});
        const shared='C:/fixture/runs/referenced.out';
        const original={...problem,srcPath:'C:/fixture/output-ownership.cpp',customCheckerPath:undefined,
            tests:[{id:1,input:'',output:'',storage:'file',inputFile:'C:/fixture/cache/ownership.in',outputFile:'C:/fixture/cache/ownership.out'}]};
        window.problem=original;
        await post({command:'new-problem',problem});
        await running('owned-output',problem);await receive('owned-output',problem,shared);
        await post({command:'local-run-state',state:{phase:'idle'}});
        window.problem={...original,tests:[{...original.tests[0],inputFile:'C:/fixture/cache/ownership-next.in'}]};
        await post({command:'new-problem',problem});
        await running('changed-input',problem);
        await receive('changed-input',original,'C:/fixture/runs/rejected-input.out');
        await receive('changed-input',original,shared);
        await receive('obsolete-run',problem,'C:/fixture/runs/rejected-run.out');
        const unseen={...problem,srcPath:'C:/fixture/no-output-view.cpp'};
        await receive('changed-input',unseen,'C:/fixture/runs/rejected-view.out');
        await receive('changed-input',unseen,shared);
        await post({command:'local-run-state',state:{phase:'idle'}});
        const rejected={discarded:discarded(),prior:document.querySelector('.received-textarea').value,
            verdict:document.querySelector('.case').dataset.verdict??null};
        await running('deleted-case',problem);
        // Busy deletion is disabled; simulate the host replacing the testcase list.
        await post({command:'new-problem',problem:{...problem,tests:[]}});
        await receive('deleted-case',problem,'C:/fixture/runs/rejected-deleted.out');
        await post({command:'local-run-state',state:{phase:'idle'}});
        const afterDeletion=discarded();

        // The same path can remain in another cached problem after one case is removed.
        const cross='C:/fixture/runs/shared-views.out';
        const first={...original,srcPath:'C:/fixture/output-owner-a.cpp'};
        const second={...original,srcPath:'C:/fixture/output-owner-b.cpp'};
        await post({command:'new-problem',problem:first});
        await running('owner-a',first);await receive('owner-a',first,cross);
        await post({command:'local-run-state',state:{phase:'idle'}});
        await post({command:'new-problem',problem:second});
        await running('owner-b',second);await receive('owner-b',second,cross);
        await post({command:'local-run-state',state:{phase:'idle'}});
        await post({command:'new-problem',problem:first});
        document.querySelector('.delete-testcase').click();await wait();
        const oneOwnerRemoved=discarded().filter(path=>path===cross);
        await post({command:'new-problem',problem:second});
        const remainingOutput=document.querySelector('.received-textarea').value;
        document.querySelector('.delete-testcase').click();await wait();
        const allOwnersRemoved=discarded().filter(path=>path===cross);

        // Accepted cancellation output stays available until its case is deleted.
        const cancelled='C:/fixture/runs/cancelled.out';
        await post({command:'new-problem',problem:original});
        await running('cancelled-output',original);
        await receive('cancelled-output',original,cancelled,{cancelled:true,pass:null});
        await post({command:'local-run-state',state:{phase:'idle'}});
        const stopped={output:document.querySelector('.received-textarea').value,
            verdict:document.querySelector('.case').dataset.verdict,
            discarded:discarded().filter(path=>path===cancelled)};
        document.querySelector('.delete-testcase').click();await wait();
        return {rejected,afterDeletion,oneOwnerRemoved,remainingOutput,allOwnersRemoved,stopped,
            finalDiscarded:discarded()};
    })()`);
    assert.deepEqual(ownership.rejected, {
        discarded: [
            'C:/fixture/runs/rejected-input.out',
            'C:/fixture/runs/rejected-run.out',
            'C:/fixture/runs/rejected-view.out',
        ],
        prior: 'C:/fixture/runs/referenced.out',
        verdict: null,
    });
    assert.deepEqual(ownership.afterDeletion, [
        ...ownership.rejected.discarded,
        'C:/fixture/runs/referenced.out',
        'C:/fixture/runs/rejected-deleted.out',
    ]);
    assert.deepEqual(ownership.oneOwnerRemoved, []);
    assert.equal(ownership.remainingOutput, 'C:/fixture/runs/shared-views.out');
    assert.deepEqual(ownership.allOwnersRemoved, ['C:/fixture/runs/shared-views.out']);
    assert.deepEqual(ownership.stopped, {
        output: 'C:/fixture/runs/cancelled.out', verdict: 'Cancelled', discarded: [],
    });
    assert.equal(ownership.finalDiscarded.filter(path=>path==='C:/fixture/runs/cancelled.out').length, 1);
    assert.equal(ownership.finalDiscarded.some(path=>path.includes('/cache/')), false);
};
