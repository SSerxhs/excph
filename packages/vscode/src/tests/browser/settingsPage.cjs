const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ send, evaluate, frameId, root }) => {
    const code = fs.readFileSync(
        path.join(root, 'dist', 'extension.js'),
        'utf8',
    );
    const acorn = require(
        require.resolve('acorn', {
            paths: [path.dirname(require.resolve('webpack'))],
        }),
    );
    const nodes = [acorn.parse(code, { ecmaVersion: 'latest' })];
    const scripts = [];
    const templates = [];
    while (nodes.length) {
        const node = nodes.pop();
        const source = code.slice(node.start, node.end);
        if (
            node.type === 'FunctionDeclaration' &&
            source.includes('save-status') &&
            source.includes('acquireVsCodeApi')
        )
            scripts.push(node);
        if (
            node.type === 'ArrowFunctionExpression' &&
            node.body.type === 'TemplateLiteral' &&
            source.includes('<!doctype html>') &&
            source.includes('save-status')
        )
            templates.push(node);
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) {
                for (const child of value)
                    if (child && typeof child.type === 'string')
                        nodes.push(child);
            } else if (value && typeof value.type === 'string')
                nodes.push(value);
        }
    }
    assert.equal(
        scripts.length,
        1,
        'Production settings script must be identifiable',
    );
    assert.equal(
        templates.length,
        1,
        'Production settings HTML must be identifiable',
    );
    const script = scripts[0];
    const template = templates[0];
    // Exercise the shipped minified function and its closure-free toString(), not a dev copy.
    const settingsHtml = new Function(
        script.id.name,
        `return (${code.slice(template.start, template.end)});`,
    )(new Function(`return (${code.slice(script.start, script.end)});`)());
    const { readSettingsCatalog } = require(
        path.join(root, 'out', 'settings', 'SettingsCatalog.js'),
    );
    const nonce = 'isolated-settings-fixture';
    const html = settingsHtml(nonce).replace(
        `<script nonce="${nonce}">`,
        `<script nonce="${nonce}">
        window.settingsSent = [];
        window.acquireVsCodeApi = () => ({
            getState: () => ({}), setState() {},
            postMessage: message => settingsSent.push(message)
        });
    </script><script nonce="${nonce}">`,
    );
    await send('Page.setDocumentContent', { frameId, html });
    const snapshot = {
        scope: 'user',
        workspaceAvailable: true,
        shortcuts: [
            { command: 'cph.runTestCases', key: 'ctrl+alt+[KeyB]', name: '运行' },
            { command: 'cph.submitSolution', key: 'ctrl+alt+[KeyS]', name: '提交' },
        ],
        shortcutCodes: ['KeyB', 'KeyS', 'KeyQ', 'KeyR'],
        settings: readSettingsCatalog(root).map((item) => ({
            ...item,
            value: item.defaultValue,
            effective: item.defaultValue,
            explicit: false,
            overridden: false,
        })),
        languages: [
            {
                id: 'cpp',
                label: 'C++',
                enabled: true,
                template: '',
                fields: [],
                runs: [{id:1,fields:[
                    { key: 'name', label: '名称', value: '调试' },
                    { key: 'command', label: '编译命令', value: 'g++' },
                    { key: 'args', label: '编译参数', value: '' },
                ]}],
            },
            {
                id: 'python',
                label: 'Python',
                enabled: false,
                template: '',
                fields: [],
                runs: [{id:1,fields:[
                    { key: 'name', label: '名称', value: '运行' },
                    { key: 'command', label: '解释器', value: 'python3' },
                    { key: 'args', label: '解释器参数', value: '' },
                ]}],
            },
        ],
    };
    await evaluate(`window.settingsSnapshot = ${JSON.stringify(snapshot)};
        window.settingsPost = data => window.dispatchEvent(new MessageEvent('message', {data}));
        settingsPost({type:'snapshot',snapshot:settingsSnapshot});
        window.settingsEdit = (input, text) => {
            input.value = text;
            input.dispatchEvent(new Event('input', {bubbles:true}));
            input.dispatchEvent(new Event('change', {bubbles:true}));
        };
        document.querySelector('[data-tab=languages]').click();
        document.querySelector('[data-language=cpp] .language-disclosure').click();
        window.commandInput = document.getElementById('field-language:cpp:run:1:command');
        window.argsInput = document.getElementById('field-language:cpp:run:1:args');
        commandInput.focus();
        settingsEdit(commandInput, 'clang++');
        argsInput.focus();
        argsInput.value = '-O2 -std=c++20';
        argsInput.dispatchEvent(new Event('input', {bubbles:true}));
        settingsSnapshot.languages[0].runs[0].fields[1].value = 'clang++';
        settingsPost({type:'result', requestId:settingsSent.at(-1).requestId, ok:true, snapshot:settingsSnapshot});`);
    assert.deepEqual(
        await evaluate(`({
        focused:document.activeElement === argsInput,
        value:argsInput.value,
        sameInput:argsInput === document.getElementById('field-language:cpp:run:1:args'),
        open:!document.querySelector('[data-language=cpp] .language-options').hidden
    })`),
        { focused: true, value: '-O2 -std=c++20', sameInput: true, open: true },
    );
    await evaluate(`argsInput.dispatchEvent(new Event('change', {bubbles:true}));
        settingsPost({type:'result', requestId:settingsSent.at(-1).requestId, ok:false,
            error:'Fixture permission denied', snapshot:settingsSnapshot});`);
    assert.equal(await evaluate(`document.activeElement === argsInput`), true);
    assert.equal(await evaluate(`argsInput.value`), '-O2 -std=c++20');
    assert.match(
        await evaluate(`document.getElementById('save-status').textContent`),
        /Fixture permission denied/,
    );
    await evaluate(`document.querySelector('[data-tab=display]').click();
        window.layoutInput = document.getElementById('field-setting:general.outputLayout');
        settingsEdit(layoutInput, 'stacked');`);
    assert.deepEqual(
        await evaluate(
            `({key:settingsSent.at(-1).key,value:settingsSent.at(-1).value})`,
        ),
        { key: 'general.outputLayout', value: 'stacked' },
    );
    await evaluate(`settingsSnapshot.settings.find(item => item.key === 'general.outputLayout').value = 'stacked';
        settingsPost({type:'result',requestId:settingsSent.at(-1).requestId,ok:true,snapshot:settingsSnapshot});
        document.querySelector('[data-tab=local]').click();
        window.shortcutInput = document.getElementById('shortcut-cph.runTestCases');
        window.shortcutRow = shortcutInput.closest('.setting');
        window.shortcutButton = shortcutRow.querySelector('button');
        window.shortcutCancel = shortcutRow.querySelectorAll('button')[1];
        window.shortcutStatus = shortcutRow.querySelector('[role=status]');
        window.recordShortcut = code => {
            shortcutButton.click();
            const capture = settingsSent.at(-1);
            settingsPost({type:'shortcut-capture',requestId:capture.requestId,active:true});
            shortcutInput.dispatchEvent(new KeyboardEvent('keydown', {
                code, ctrlKey:true, bubbles:true, cancelable:true
            }));
            shortcutButton.click();
            return settingsSent.at(-1);
        };
        window.warnedShortcut = recordShortcut('KeyQ');
        settingsSnapshot.shortcuts[0].key = 'ctrl+[KeyQ]';
        settingsPost({type:'result',requestId:warnedShortcut.requestId,ok:true,
            warning:'已保存；可能与其他快捷键冲突。',snapshot:settingsSnapshot});`);
    assert.deepEqual(
        await evaluate(`({
            value:shortcutInput.value, recording:shortcutInput.classList.contains('recording'),
            button:shortcutButton.textContent, cancelHidden:shortcutCancel.hidden,
            warning:shortcutStatus.textContent, warningStyle:shortcutStatus.classList.contains('warning'),
            errorStyle:shortcutStatus.classList.contains('error'),
            globalStatus:document.getElementById('save-status').textContent,
            captureReleased:settingsSent.at(-1).type === 'shortcut-capture' && !settingsSent.at(-1).active
        })`),
        {
            value: 'Ctrl + Q', recording: false, button: '设置', cancelHidden: true,
            warning: '已保存；可能与其他快捷键冲突。', warningStyle: true,
            errorStyle: false, globalStatus: '', captureReleased: true,
        },
    );
    await evaluate(`settingsPost({type:'snapshot',snapshot:settingsSnapshot});
        window.dispatchEvent(new Event('blur'));`);
    assert.equal(await evaluate('shortcutStatus.textContent'), '已保存；可能与其他快捷键冲突。');
    await evaluate(`shortcutButton.click();`);
    assert.deepEqual(
        await evaluate(`({text:shortcutStatus.textContent, warning:shortcutStatus.classList.contains('warning')})`),
        { text: '', warning: false },
    );
    await evaluate(`settingsPost({type:'shortcut-capture',requestId:settingsSent.at(-1).requestId,active:true});
        shortcutInput.dispatchEvent(new KeyboardEvent('keydown', {
            code:'KeyR',ctrlKey:true,bubbles:true,cancelable:true
        }));
        shortcutButton.click();
        settingsPost({type:'result',requestId:settingsSent.at(-1).requestId,ok:false,
            error:'运行快捷键不能重复。',snapshot:settingsSnapshot});`);
    assert.deepEqual(
        await evaluate(`({recording:shortcutInput.classList.contains('recording'),
            error:shortcutStatus.classList.contains('error'),
            warning:shortcutStatus.classList.contains('warning'),
            savedKey:settingsSnapshot.shortcuts[0].key})`),
        { recording: true, error: true, warning: false, savedKey: 'ctrl+[KeyQ]' },
    );
    await evaluate(`shortcutCancel.click();`);
    assert.equal(await evaluate('shortcutInput.value'), 'Ctrl + Q');
    await evaluate(`window.cleanShortcut = recordShortcut('KeyR');
        settingsSnapshot.shortcuts[0].key = 'ctrl+[KeyR]';
        settingsPost({type:'result',requestId:cleanShortcut.requestId,ok:true,snapshot:settingsSnapshot});`);
    assert.deepEqual(
        await evaluate(`({value:shortcutInput.value,recording:shortcutInput.classList.contains('recording'),
            status:shortcutStatus.textContent,warning:shortcutStatus.classList.contains('warning'),
            error:shortcutStatus.classList.contains('error')})`),
        { value: 'Ctrl + R', recording: false, status: '', warning: false, error: false },
    );
    for (const width of [720, 320]) {
        await send('Emulation.setDeviceMetricsOverride', {
            width,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
        });
        assert.equal(
            await evaluate(
                `document.documentElement.scrollWidth <= ${width} + 1`,
            ),
            true,
        );
    }
    await evaluate(`document.getElementById('search').value = 'PyPy';
        document.getElementById('search').dispatchEvent(new Event('input', {bubbles:true}));`);
    assert.equal(
        await evaluate(
            `document.querySelector('[data-section=browser]').hidden`,
        ),
        false,
    );
    assert.equal(
        await evaluate(`document.querySelector('[data-section=local]').hidden`),
        true,
    );
    console.log(
        'Settings browser: input focus, drafts, shortcut warnings, error feedback, navigation and narrow layout passed.',
    );
};
