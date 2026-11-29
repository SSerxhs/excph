const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const root = path.resolve(__dirname, '..', '..', '..');
const WebSocket = require('ws');
const browserExecutable = process.env.EXCPH_BROWSER_EXECUTABLE;
if (!browserExecutable)
    throw new Error(
        'Set EXCPH_BROWSER_EXECUTABLE to a Chromium-based browser.',
    );
const profile = fs.mkdtempSync(
    path.join(require('node:os').tmpdir(), 'excph-output-ui-'),
);
const child = spawn(
    browserExecutable,
    [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
);
const childClosed = new Promise((resolve) => child.once('close', resolve));
let socket;
const pending = new Map();
let nextId = 0;
let session;
let stderr = '';
child.stderr.on('data', (data) => {
    stderr += data.toString();
});

async function send(method, params = {}, sessionId = session) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`CDP timeout: ${method}`));
        }, 8000);
        pending.set(id, {
            resolve(value) {
                clearTimeout(timer);
                resolve(value);
            },
            reject(error) {
                clearTimeout(timer);
                reject(error);
            },
        });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
}

async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
    });
    if (result.exceptionDetails)
        throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
}

async function main() {
    const endpoint = await new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error(`Browser startup: ${stderr}`)),
            15000,
        );
        child.once('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.once('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`Browser exited ${code}: ${stderr}`));
        });
        child.stderr.on('data', () => {
            const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (match) {
                clearTimeout(timer);
                resolve(match[1]);
            }
        });
    });
    socket = new WebSocket(endpoint);
    await once(socket, 'open');
    socket.on('message', (raw) => {
        const data = JSON.parse(raw.toString());
        const item = pending.get(data.id);
        if (!item) return;
        pending.delete(data.id);
        if (data.error) item.reject(new Error(JSON.stringify(data.error)));
        else item.resolve(data.result);
    });
    const { targetId } = await send('Target.createTarget', {
        url: 'about:blank',
    });
    const attached = await send('Target.attachToTarget', {
        targetId,
        flatten: true,
    });
    session = attached.sessionId;
    await send('Network.enable');
    await send('Network.setBlockedURLs', { urls: ['http://*', 'https://*'] });
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', {
        width: 720,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
    });
    const { frameTree } = await send('Page.getFrameTree');
    const css = fs.readFileSync(path.join(root, 'dist', 'app.css'), 'utf8');
    await send('Page.setDocumentContent', {
        frameId: frameTree.frame.id,
        html: `<html><head><style>:root {
            --vscode-font-family:'Segoe UI','Microsoft YaHei UI',sans-serif;--vscode-font-size:13px;
            --vscode-editor-font-family:Consolas,'Courier New',monospace;--vscode-editor-font-size:14px;
            --vscode-input-background:#1e1e1e;--vscode-input-foreground:#ddd;
            --vscode-diffEditor-removedTextBackground:rgba(255,70,70,.3);
        } ${css}</style></head><body><div id="app"></div></body></html>`,
    });
    await evaluate(`window.translations = {
        expectedOutputLabel: 'Expected output', receivedOutputLabel: 'Received output',
        copy: 'Copy', set: 'Set'
    };
    window.fetch = async () => ({json: async () => ({})});
    window.sent = [];
    window.layoutObserverErrors = [];
    window.addEventListener('error', event => {
        if (/^ResizeObserver loop/.test(event.message))
            layoutObserverErrors.push(performance.now());
    });
    window.persisted = {};
    window.vscodeApi = {getState: () => persisted, setState: value => { window.persisted = value; }, postMessage: m => sent.push(m)};
    Object.defineProperty(navigator, 'clipboard', {
        configurable:true, value:{writeText:async text => { window.copied = text; }}
    });
    window.wait = () => new Promise(resolve => setTimeout(resolve, 120));
    window.post = async data => {
        window.dispatchEvent(new MessageEvent('message', {data})); await wait();
    };`);
    await evaluate(
        fs.readFileSync(path.join(root, 'dist', 'frontend.module.js'), 'utf8'),
    );
    await evaluate(`(async () => {
        await wait();
        window.expected = Array.from({length: 45}, (_, i) =>
            'row ' + i + ' ' + 'abcdefgh '.repeat(12)).join('\\n');
        window.actual = expected.replace('abcdefgh', 'ijklmnop');
        window.problem = { name: 'Offline layout fixture', url: '', group: '',
            srcPath: 'C:\\\\offline\\\\main.cpp', interactive: false,
            memoryLimit: 256, timeLimit: 1000,
            tests: [{id:1, input:'', output:expected}] };
        await post({command:'new-problem', problem});
        await post({command:'local-run-state',
            state:{phase:'running', runId:'r', srcPath:problem.srcPath, caseId:1}});
        await post({command:'run-single-result', runId:'r', problem,
            result:{id:1, code:0, signal:null, stdout:actual, stderr:'',
                pass:false, runtimeError:false, time:1, timeOut:false,
                checkerId:'wcmp', expectedOutput:expected}});
        await post({command:'local-run-state', state:{phase:'idle'}});
    })()`);
    for (const width of [720, 320]) {
        await send('Emulation.setDeviceMetricsOverride', {
            width,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
        });
        await evaluate('wait()');
        const geometry = await evaluate(`(() => {
            const input = document.querySelector('.input-textarea');
            const a = document.querySelector('.expected-textarea');
            const b = document.querySelector('.received-textarea');
            const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
            const inputStyle = getComputedStyle(input);
            const expectedStyle = getComputedStyle(a);
            const actualStyle = getComputedStyle(b);
            return {
                marks: document.querySelectorAll('mark').length,
                toolbar: !!document.querySelector('.output-view-toolbar'),
                sideBySide: !!document.querySelector('.output-fields.sideBySide'),
                topDifference: Math.abs(x.top-y.top),
                separated: x.right <= y.left,
                originalTypography:
                    inputStyle.fontFamily === expectedStyle.fontFamily &&
                    inputStyle.fontFamily === actualStyle.fontFamily &&
                    inputStyle.fontSize === expectedStyle.fontSize &&
                    inputStyle.fontSize === actualStyle.fontSize &&
                    inputStyle.lineHeight === expectedStyle.lineHeight &&
                    inputStyle.lineHeight === actualStyle.lineHeight,
                fontSize: parseFloat(inputStyle.fontSize),
                lineHeight: parseFloat(inputStyle.lineHeight),
                expectedUnchanged: a.value === expected, actualUnchanged: b.value === actual
            };
        })()`);
        assert.equal(geometry.marks, 0);
        assert.equal(geometry.toolbar, false);
        assert.equal(geometry.sideBySide, true);
        assert.ok(geometry.topDifference <= 1, JSON.stringify(geometry));
        assert.equal(geometry.separated, true);
        assert.equal(geometry.originalTypography, true);
        assert.ok(geometry.lineHeight / geometry.fontSize <= 1.21, JSON.stringify(geometry));
        assert.equal(
            geometry.expectedUnchanged && geometry.actualUnchanged,
            true,
        );
        console.log(JSON.stringify({ width, ...geometry }));
    }
    await evaluate(`(async () => {
        await post({command:'local-run-state',
            state:{phase:'running', runId:'short', srcPath:problem.srcPath, caseId:1}});
        await post({command:'run-single-result', runId:'short', problem,
            result:{id:1, code:0, signal:null, stdout:'short output', stderr:'',
                pass:false, runtimeError:false, time:1, timeOut:false,
                checkerId:'wcmp', expectedOutput:expected}});
        await post({command:'local-run-state', state:{phase:'idle'}});
    })()`);
    const asymmetric = await evaluate(`(() => {
        const a = document.querySelector('.expected-textarea').getBoundingClientRect();
        const b = document.querySelector('.received-textarea').getBoundingClientRect();
        return {topDifference:Math.abs(a.top-b.top), separated:a.right <= b.left};
    })()`);
    assert.ok(asymmetric.topDifference <= 1, JSON.stringify(asymmetric));
    assert.equal(asymmetric.separated, true);
    console.log(JSON.stringify({ asymmetricOutput: asymmetric }));
    await evaluate(`(async () => {
        window.expected = 'short';
        window.actual = 'x '.repeat(60000);
        window.problem = {...problem, tests:[{id:1, input:'', output:expected}]};
        await post({command:'new-problem', problem});
        await post({command:'local-run-state',
            state:{phase:'running', runId:'truncated', srcPath:problem.srcPath, caseId:1}});
        await post({command:'run-single-result', runId:'truncated', problem,
            result:{id:1, code:0, signal:null, stdout:actual, stderr:'',
                pass:false, runtimeError:false, time:1, timeOut:false,
                checkerId:'wcmp', expectedOutput:expected}});
        await post({command:'local-run-state', state:{phase:'idle'}});
        document.querySelector('.received-textarea')
            .closest('.textarea-container').querySelector('.clipboard').click();
        await wait();
    })()`);
    const truncated = await evaluate(`(() => {
        const a = document.querySelector('.expected-textarea');
        const b = document.querySelector('.received-textarea');
        const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
        return {
            topDifference:Math.abs(x.top-y.top),
            previewLength:b.value.length, copiedLength:copied.length,
            marks:document.querySelectorAll('mark').length,
            previewStartsTruncated:b.value.startsWith('[Truncated]\\n')
        };
    })()`);
    assert.ok(truncated.topDifference <= 1, JSON.stringify(truncated));
    assert.equal(truncated.previewLength, 100012);
    assert.equal(truncated.copiedLength, 120000);
    assert.equal(truncated.marks, 0);
    assert.equal(truncated.previewStartsTruncated, true);
    console.log(JSON.stringify({ truncatedOutput: truncated }));
    await evaluate(`post({command:'output-view-settings',
        settings:{outputLayout:'stacked'}})`);
    const stacked = await evaluate(`(() => {
        const a = document.querySelector('.expected-textarea').getBoundingClientRect();
        const b = document.querySelector('.received-textarea').getBoundingClientRect();
        return {stacked:b.top >= a.bottom, marks:document.querySelectorAll('mark').length};
    })()`);
    assert.equal(stacked.stacked, true);
    assert.equal(stacked.marks, 0);
    console.log(
        'Production output fields: original UI, side-by-side geometry and hidden layout setting passed.',
    );
    // Compact line spacing must keep imported group backgrounds and scrolling aligned.
    await evaluate(`(async()=>{
        const input=Array.from({length:36},(_,i)=>String(i+1)+'  10  100').join('\\n');
        const grouped={...problem,tests:[{id:1,input,output:'1',sampleGroups:{input:{text:input,groups:Array.from({length:36},(_,i)=>1+Math.floor(i/3))}}}]};
        await post({command:'new-problem',problem:grouped});
        const field=document.querySelector('.input-textarea');
        field.scrollTop=field.scrollHeight;field.dispatchEvent(new Event('scroll'));
    })()`);
    const grouped = await evaluate(`(()=>{
        const field=document.querySelector('.input-textarea'), style=getComputedStyle(field);
        return {highlighted:field.dataset.sampleGroups==='true',
            backgroundHeight:parseFloat(style.backgroundSize.split(' ')[1]),
            lineHeight:parseFloat(style.lineHeight), padding:parseFloat(style.paddingTop),
            backgroundTop:parseFloat(style.backgroundPositionY),scrollTop:field.scrollTop,
            horizontalOverflow:document.documentElement.scrollWidth>innerWidth};
    })()`);
    assert.equal(grouped.highlighted, true);
    assert.ok(Math.abs(grouped.backgroundHeight - 36 * grouped.lineHeight) < 0.5, JSON.stringify(grouped));
    assert.ok(Math.abs(grouped.backgroundTop - (grouped.padding - grouped.scrollTop)) < 0.5, JSON.stringify(grouped));
    assert.equal(grouped.horizontalOverflow, false);
    // Old imports with a uniform default group must also lose their fake tint.
    await evaluate(`(async()=>{
        const input='3\\n1 2 3';
        await post({command:'new-problem',problem:{...problem,tests:[{id:1,input,output:'6',
            sampleGroups:{input:{text:input,groups:[1,1]}}}]}});
    })()`);
    assert.equal(await evaluate(`document.querySelector('.input-textarea').dataset.sampleGroups`), undefined);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.input-textarea')).backgroundImage`), 'none');
    console.log('Browser checks: idle layout');
    await require('./idleLayout.cjs')({ send, evaluate });
    console.log('Browser checks: testcase navigator');
    await require('./testcaseNavigator.cjs')({ send, evaluate, root });
    console.log('Browser checks: case layout');
    await require('./caseLayout.cjs')({ send, evaluate, root });
    console.log('Browser checks: responsive wrapping');
    await require('./wordWrap.cjs')({ send, evaluate, root });
    console.log('Browser checks: run buttons');
    await require('./runActionLock.cjs')({ evaluate });
    console.log('Browser checks: testcase import');
    await require('./importCases.cjs')({ evaluate, send });
    console.log('Browser checks: file testcase paths');
    await require('./fileCases.cjs')({ evaluate, send });
    console.log('Browser checks: settings');
    await require('./settingsPage.cjs')({
        send,
        evaluate,
        frameId: frameTree.frame.id,
        root,
    });
    const observerErrors = await evaluate('layoutObserverErrors');
    // One notification during a deliberate resize can be benign. Repeated
    // frame-by-frame notifications indicate an ongoing layout feedback loop.
    const observerBursts = observerErrors.filter((time, index) =>
        index >= 2 && time - observerErrors[index - 2] <= 100);
    assert.deepEqual(observerBursts, [], JSON.stringify({observerErrors}));
    console.log('Browser checks completed.');
}

let mainTimeout;
Promise.race([
    main(),
    new Promise((_, reject) => {
        mainTimeout = setTimeout(() => reject(new Error(
            'Browser checks exceeded 150 seconds; closing the test browser.',
        )), 150000);
    }),
])
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(async () => {
        clearTimeout(mainTimeout);
        if (socket?.readyState === WebSocket.OPEN) {
            try {
                await send('Browser.close', {}, undefined);
            } catch (error) {
                console.error(`Browser close: ${error.message}`);
            }
            socket.close();
        }
        if (child.exitCode === null && child.pid) {
            const timer = setTimeout(() => {
                if (child.exitCode === null) {
                    try {
                        if (process.platform === 'win32')
                            execFileSync(
                                'taskkill',
                                ['/PID', String(child.pid), '/T', '/F'],
                                { stdio: 'ignore' },
                            );
                        else child.kill('SIGKILL');
                    } catch (error) {
                        // Chrome can exit between checking child.exitCode and
                        // invoking taskkill. Keep real cleanup failures visible.
                        if (child.exitCode !== null || child.signalCode !== null) return;
                        try {
                            process.kill(child.pid, 0);
                        } catch (probeError) {
                            if (probeError.code === 'ESRCH') return;
                        }
                        throw error;
                    }
                }
            }, 5000);
            await childClosed;
            clearTimeout(timer);
        }
        for (let attempt = 0; attempt < 10; attempt++) {
            try {
                fs.rmSync(profile, { recursive: true, force: true });
                break;
            } catch (error) {
                if (attempt === 9) throw error;
                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        }
    });
