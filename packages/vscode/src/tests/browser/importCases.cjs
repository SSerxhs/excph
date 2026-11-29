const assert = require('node:assert/strict');

module.exports = async ({ evaluate, send }) => {
    await send('Emulation.setDeviceMetricsOverride', {
        width: 320,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
    });
    const native = await evaluate(`(async()=>{
        await post({command:'local-run-state',state:{phase:'idle'}});
        window.problem={name:'Import fixture',url:'',group:'',srcPath:'C:/fixture/import.cpp',
            interactive:false,memoryLimit:256,timeLimit:1000,localTimeLimitMs:2500,
            tests:[{id:1,input:'1 2',output:'3',storage:'inline'},
                {id:2,input:'2\\n1 2',output:'3',storage:'inline',
                    sampleGroups:{input:{text:'2\\n1 2',groups:[0,1]}}}]};
        await post({command:'new-problem',problem});
        document.querySelector('#testcase-tab-1').click();await wait();
        const edit=async(selector,value)=>{
            const field=document.querySelector(selector);
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,value);
            field.dispatchEvent(new Event('input',{bubbles:true}));await wait();
        };
        await edit('.input-textarea','4 6');
        await edit('.expected-textarea','10');
        document.querySelector('.import-testcases').click();await wait();
        const label=document.querySelector('.import-data-files').textContent.trim();
        const example=JSON.parse(document.querySelector('.page textarea').value);
        const overflow=document.documentElement.scrollWidth>innerWidth;
        document.querySelector('.import-data-files').click();await wait();
        const first=sent.filter(x=>x.command==='import-testcase-files').at(-1);
        const closed=document.querySelector('.page')===null;
        window.problem={...first.problem,tests:[...first.problem.tests,
            {id:3,input:'',output:'',storage:'file',inputFile:'C:/fixture/3.in',outputFile:'C:/fixture/3.out'}]};
        await post({command:'new-problem',problem});
        document.querySelector('.import-testcases').click();await wait();
        document.querySelector('.import-data-files').click();await wait();
        const roundTrip=sent.filter(x=>x.command==='import-testcase-files').at(-1).problem;
        return {label,example,overflow,first:first.problem,closed,roundTrip};
    })()`);
    assert.equal(native.label, '选择数据文件、目录或 ZIP');
    assert.equal(native.overflow, false);
    assert.deepEqual(native.example, [
        { input: '4 6', output: '10' },
        { input: '10 20', output: '30' },
    ]);
    assert.equal(native.first.srcPath, 'C:/fixture/import.cpp');
    assert.equal(native.first.localTimeLimitMs, 2500);
    assert.deepEqual(native.first.tests[0], {
        id: 1,
        input: '4 6',
        output: '10',
        storage: 'inline',
        sampleGroups: {},
    });
    assert.deepEqual(native.first.tests[1].sampleGroups, {
        input: { text: '2\n1 2', groups: [0, 1] },
    });
    assert.equal(native.closed, true);
    assert.deepEqual(native.roundTrip.tests, [
        ...native.first.tests,
        { id: 3, input: '', output: '', storage: 'file', inputFile: 'C:/fixture/3.in', outputFile: 'C:/fixture/3.out' },
    ]);

    await send('Emulation.setDeviceMetricsOverride', {
        width: 720,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
    });
    const guards = await evaluate(`(async()=>{
        document.querySelector('.import-testcases').click();await wait();
        const picker=document.querySelector('#cph-import-file-picker');
        const transfer=new DataTransfer();
        transfer.items.add(new File([JSON.stringify([{input:'7 8',output:'15'}])],
            'testcases.json',{type:'application/json'}));
        picker.files=transfer.files;picker.dispatchEvent(new Event('change',{bubbles:true}));await wait();
        const phaseResults=[];
        const count=()=>sent.filter(x=>x.command==='import-testcase-files').length;
        for(const phase of ['compiling','running','checking','cancelling']){
            await post({command:'local-run-state',state:{phase,runId:'import-'+phase,srcPath:problem.srcPath,caseId:1}});
            const controls=['.import-testcases','.import-data-files','.import-json-file',
                '#cph-import-file-picker','.page .btn-green'].map(selector=>document.querySelector(selector));
            const disabled=controls.every(control=>control.disabled);
            const before=count();
            document.querySelector('.import-data-files').click();
            document.querySelector('.page .btn-green').click();await wait();
            phaseResults.push({phase,disabled,requests:count()-before,pageVisible:!!document.querySelector('.page')});
        }
        await post({command:'local-run-state',state:{phase:'idle'}});
        const before=count();
        document.querySelector('.main-btn').click();
        document.querySelector('.import-data-files').click();
        document.querySelector('.page .btn-green').click();await wait();
        const immediate={requests:count()-before,pageVisible:!!document.querySelector('.page'),
            disabled:document.querySelector('.import-data-files').disabled&&document.querySelector('.page .btn-green').disabled};
        await post({command:'local-run-state',state:{phase:'idle'}});
        document.querySelector('.page .btn-green').click();await wait();
        const jsonClosed=!document.querySelector('.page');
        document.querySelector('.import-testcases').click();await wait();
        document.querySelector('.import-data-files').click();await wait();
        const combined=sent.filter(x=>x.command==='import-testcase-files').at(-1).problem.tests;
        return {phaseResults,immediate,jsonClosed,combined};
    })()`);
    assert.deepEqual(
        guards.phaseResults,
        ['compiling', 'running', 'checking', 'cancelling'].map((phase) => ({
            phase,
            disabled: true,
            requests: 0,
            pageVisible: true,
        })),
    );
    assert.deepEqual(guards.immediate, {
        requests: 0,
        pageVisible: true,
        disabled: true,
    });
    assert.equal(guards.jsonClosed, true);
    assert.deepEqual(guards.combined.slice(0, 3), native.roundTrip.tests);
    assert.equal(guards.combined.length, 4);
    assert.equal(guards.combined[3].input, '7 8');
    assert.equal(guards.combined[3].output, '15');

    const ids = await evaluate(`(async()=>{
        const originalNow=Date.now;
        try{
            Date.now=()=>1000;
            window.problem={...problem,tests:[
                {id:2000,input:'',output:'',storage:'file',inputFile:'C:/fixture/2000.in',outputFile:'C:/fixture/2000.out'},
                {id:2001,input:'',output:'',storage:'file',inputFile:'C:/fixture/2001.in',outputFile:'C:/fixture/2001.out'}]};
            await post({command:'new-problem',problem});
            const importJson=async(cases)=>{
                document.querySelector('.import-testcases').click();await wait();
                const transfer=new DataTransfer();
                transfer.items.add(new File([JSON.stringify(cases)],'testcases.json',{type:'application/json'}));
                const picker=document.querySelector('#cph-import-file-picker');
                picker.files=transfer.files;picker.dispatchEvent(new Event('change',{bubbles:true}));await wait();
                document.querySelector('.page .btn-green').click();await wait();
            };
            await importJson([{input:'7 8',output:'15'},{input:'10 20',output:'30'}]);
            const add=document.querySelector('.testcase-add');
            add.click();add.click();await wait();
            await importJson([{input:'20 30',output:'50'}]);
            Date.now=()=>3000;
            add.click();add.click();await wait();
            document.querySelector('.import-testcases').click();await wait();
            document.querySelector('.import-data-files').click();await wait();
            const tests=sent.filter(x=>x.command==='import-testcase-files').at(-1).problem.tests;
            return {ids:tests.map(test=>test.id),inputs:tests.map(test=>test.input),
                fileStorage:tests.slice(0,2).every(test=>test.storage==='file')};
        }finally{Date.now=originalNow;}
    })()`);
    assert.deepEqual(
        ids.ids,
        [2000, 2001, 2002, 2003, 2004, 2005, 2006, 3000, 3001],
    );
    assert.equal(new Set(ids.ids).size, ids.ids.length);
    assert.deepEqual(ids.inputs, [
        '',
        '',
        '7 8',
        '10 20',
        '',
        '',
        '20 30',
        '',
        '',
    ]);
    assert.equal(ids.fileStorage, true);
};
