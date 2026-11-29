const assert = require('node:assert/strict');

module.exports = async ({ send, evaluate }) => {
    const viewport = async (width, height, density = 1) => {
        await send('Emulation.setDeviceMetricsOverride', {
            width, height, deviceScaleFactor: density, mobile: false,
        });
    };
    // Observe the rendered page rather than duplicating the layout algorithm.
    // A change may need a few layout passes, but the last 30 frames must agree.
    const stable = async (scenario) => {
        const frames = await evaluate(`new Promise(resolve => {
            const geometries = [], callbacks = [], errors = [];
            let sampleIndex = 0;
            const observer = new ResizeObserver(() => callbacks.push(sampleIndex));
            const captureError = event => {
                if (/^ResizeObserver loop/.test(event.message)) errors.push(sampleIndex);
            };
            window.addEventListener('error', captureError);
            for (const element of document.querySelectorAll('.meta, .case, .actions, .case textarea'))
                observer.observe(element);
            const sample = () => {
                const row = document.querySelector('.meta');
                geometries.push({width: document.documentElement.clientWidth,
                    height: document.documentElement.scrollHeight, scrollY,
                    hidden: Number(row.dataset.hiddenControls),
                    elements: [...document.querySelectorAll('.meta, .case, .results, .actions, .case textarea')]
                        .map(element => {
                            const rect = element.getBoundingClientRect();
                            return [rect.left, rect.top, rect.width, rect.height];
                        })});
                if (++sampleIndex < 60) requestAnimationFrame(sample);
                else {
                    observer.disconnect();
                    window.removeEventListener('error', captureError);
                    resolve({geometries: [...new Set(geometries.slice(-30).map(value => JSON.stringify(value)))],
                        callbacks: callbacks.filter(index => index >= 30).length,
                        errors: errors.filter(index => index >= 30).length,
                        first: geometries[0], last: geometries.at(-1)});
                }
            };
            requestAnimationFrame(sample);
        })`);
        const description = JSON.stringify({scenario, ...frames});
        assert.equal(frames.geometries.length, 1, description);
        assert.equal(frames.callbacks, 0, description);
        assert.equal(frames.errors, 0, description);
        return frames.last;
    };
    // Small outputs also trigger the feedback loop: the checker is 2 px taller
    // than the remaining header, while the page scrollbar consumes 10 px.
    await evaluate(`(async () => {
        window.idleLayoutProblem = {
            name: 'Idle layout', url: '', group: '', interactive: false,
            srcPath: 'C:/fixture/idle-layout.cpp', memoryLimit: 256, timeLimit: 1000,
            tests: [{id: 1, input: Array.from({length: 8}, () => '1 2').join('\\n'),
                output: ['12345', '12345', '123', '123'].join('\\n')}]
        };
        const fallback = document.createElement('style');
        fallback.id = 'idle-layout-scrollbar-fallback';
        fallback.textContent = 'html, .page {scrollbar-gutter: auto !important}';
        document.head.appendChild(fallback);
        await post({command: 'output-view-settings', settings: {
            outputLayout: 'sideBySide', runProfiles: [{id: 1, name: '运行'}]}});
        await post({command: 'new-problem', problem: idleLayoutProblem});
        await post({command: 'local-run-state', state: {phase: 'running',
            runId: 'idle-layout', srcPath: idleLayoutProblem.srcPath, caseId: 1}});
        await post({command: 'run-single-result', runId: 'idle-layout',
            problem: idleLayoutProblem, result: {id: 1, code: 0, signal: null,
                stdout: '', stderr: [26, 26, 25, 22, 16, 15].map(n => 'x'.repeat(n)).join('\\n'),
                pass: false, runtimeError: false, time: 1, timeOut: false}});
        await post({command: 'local-run-state', state: {phase: 'idle'}});
    })()`);

    for (const enlargedChecker of [false, true]) {
        await evaluate(`(() => {
            document.getElementById('idle-layout-font')?.remove();
            ${enlargedChecker ? `const style = document.createElement('style');
                style.id = 'idle-layout-font';
                style.textContent = '.checker-picker-trigger {font-size: 20px !important}';
                document.head.appendChild(style);` : ''}
        })()`);
        await send('Emulation.setDeviceMetricsOverride', {
            width: 720, height: 300, deviceScaleFactor: 1, mobile: false,
        });
        await evaluate('wait()');
        const boundary = await evaluate(`(() => {
            const row = document.querySelector('.meta'), style = getComputedStyle(row);
            const controls = ['.local-time-limit', '.pass-rate', '.checker-picker']
                .map(selector => row.querySelector(selector));
            const reserved = parseFloat(style.getPropertyValue('--header-title-min'));
            const gap = parseFloat(style.columnGap);
            const outside = document.documentElement.clientWidth - (row.clientWidth -
                parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
            return {width: Math.ceil(reserved + outside + controls.reduce((sum, element) =>
                    sum + Math.ceil(element.getBoundingClientRect().width) + gap, 0)),
                height: document.documentElement.scrollHeight,
                scrollbarWidth: innerWidth - document.documentElement.clientWidth,
                rowHeight: row.getBoundingClientRect().height};
        })()`);

        for (const scale of [1, 1.5]) {
            for (const offset of [2, 5, 9]) {
                await send('Emulation.setDeviceMetricsOverride', {
                    width: boundary.width + offset, height: boundary.height - 1,
                    deviceScaleFactor: scale, mobile: false,
                });
                await evaluate('wait()');
                const frames = await evaluate(`new Promise(resolve => {
                    const geometries = [], observer = new ResizeObserver(() => callbacks++);
                    let callbacks = 0, samples = 0;
                    const row = document.querySelector('.meta');
                    for (const element of [row, ...document.querySelectorAll('.case textarea')])
                        observer.observe(element);
                    const sample = () => {
                        if (samples === 0) callbacks = 0;
                        geometries.push({width: document.documentElement.clientWidth,
                            height: document.documentElement.scrollHeight, scrollY,
                            hidden: Number(row.dataset.hiddenControls),
                            rowHeight: row.getBoundingClientRect().height,
                            fields: [...document.querySelectorAll('.case textarea')].map(element => {
                                const rect = element.getBoundingClientRect();
                                return [rect.left, rect.top, rect.width, rect.height];
                            })});
                        if (++samples < 30) requestAnimationFrame(sample);
                        else {
                            observer.disconnect();
                            resolve({callbacks,
                                geometries: [...new Set(geometries.map(value => JSON.stringify(value)))],
                                first: geometries[0]});
                        }
                    };
                    requestAnimationFrame(sample);
                })`);
                const description = JSON.stringify({enlargedChecker, scale, offset, boundary, ...frames});
                assert.equal(frames.geometries.length, 1, description);
                assert.ok(frames.callbacks <= 1, description);
                assert.ok(frames.first.rowHeight >= boundary.rowHeight, description);
                assert.equal(frames.first.hidden, offset < boundary.scrollbarWidth ? 1 : 0, description);
            }
            // Crossing the visibility boundary must keep the same reserved row height.
            await send('Emulation.setDeviceMetricsOverride', {
                width: boundary.width + 30, height: boundary.height + 5,
                deviceScaleFactor: scale, mobile: false,
            });
            await evaluate('wait()');
            const expanded = await evaluate(`(() => {
                const row = document.querySelector('.meta');
                return {hidden: Number(row.dataset.hiddenControls), height: row.getBoundingClientRect().height};
            })()`);
            assert.equal(expanded.hidden, 0);
            assert.equal(expanded.height, boundary.rowHeight);
        }
    }
    await evaluate(`(() => {
        document.getElementById('idle-layout-font')?.remove();
        document.getElementById('idle-layout-scrollbar-fallback')?.remove();
    })()`);

    // The normal stylesheet must reserve the same width whether the page
    // overflows or not. The fallback above separately protects the height fix.
    await viewport(540, 1000);
    const tall = await stable('scrollbar gutter without overflow');
    await viewport(540, 180);
    const short = await stable('scrollbar gutter with overflow');
    const gutter = await evaluate(`({supported: CSS.supports('scrollbar-gutter: stable'),
        value: getComputedStyle(document.documentElement).scrollbarGutter})`);
    if (gutter.supported) {
        assert.ok(gutter.value.includes('stable'), JSON.stringify(gutter));
        assert.ok(tall.height <= 1000, JSON.stringify(tall));
        assert.ok(short.height > 180, JSON.stringify(short));
        assert.equal(short.width, tall.width, JSON.stringify({short, tall}));
        assert.equal(short.hidden, tall.hidden, JSON.stringify({short, tall}));
        // The footer is fixed to the viewport and the result area fills its
        // height, so their vertical positions legitimately change here.
        assert.deepEqual(short.elements.map(rect => [rect[0], rect[2]]),
            tall.elements.map(rect => [rect[0], rect[2]]), JSON.stringify({short, tall}));
        assert.equal(short.elements[0][3], tall.elements[0][3]);
    }

    // Exercise all levels of header overflow, then recover in both directions.
    const hidden = new Set();
    for (const width of [960, 540, 400, 300, 220, 300, 400, 540, 960]) {
        await viewport(width, 260);
        hidden.add((await stable(`header resize to ${width}px`)).hidden);
    }
    assert.deepEqual([...hidden].sort(), [0, 1, 2, 3]);

    // Hidden controls must still react to a theme/font update, without stale
    // reserved height or a feedback loop when shown again.
    await viewport(220, 260);
    await evaluate(`(() => {
        const style = document.createElement('style');
        style.id = 'idle-layout-font';
        style.textContent = '.problem-name {font-size: 24px !important; line-height: 1.6 !important}' +
            '.local-time-limit, .pass-rate, .checker-picker-trigger {font-size: 20px !important}';
        document.head.appendChild(style);
    })()`);
    const fontHidden = await stable('theme font changes while controls are hidden');
    await viewport(960, 260);
    const fontVisible = await stable('larger controls are shown again');
    assert.equal(fontHidden.hidden, 3);
    assert.equal(fontVisible.hidden, 0);
    assert.equal(fontHidden.elements[0][3], fontVisible.elements[0][3]);
    await evaluate(`document.getElementById('idle-layout-font')?.remove()`);
    await stable('theme font returns to normal');

    // CSS zoom changes layout units; deviceScaleFactor alone only changes DPI.
    // Also change live result/layout state at each zoom, including long wrapped
    // fields and buttons whose names force a narrow row to wrap.
    for (const zoom of [1.25, 1.5, 2]) {
        await viewport(540, 300, 1.5);
        await evaluate(`document.documentElement.style.zoom = '${zoom}'`);
        await stable(`CSS layout zoom ${zoom}`);
        await evaluate(`(async () => {
            await post({command: 'output-view-settings', settings: {
                outputLayout: 'stacked', runProfiles: [
                    {id: 1, name: '调试运行'}, {id: 2, name: '优化运行'}, {id: 3, name: '检查运行'}]}});
            await post({command: 'local-run-state', state: {phase: 'running',
                runId: 'zoom-layout', srcPath: idleLayoutProblem.srcPath, caseId: 1}});
        })()`);
        await stable(`stacked layout and running state at CSS zoom ${zoom}`);
        await evaluate(`(async () => {
            await post({command: 'run-single-result', runId: 'zoom-layout',
                problem: idleLayoutProblem, result: {id: 1, code: 1, signal: null,
                    stdout: '中文abcdefghij'.repeat(120), stderr: 'diagnostic '.repeat(40),
                    pass: false, runtimeError: true, time: 1, timeOut: false}});
            await post({command: 'local-run-state', state: {phase: 'idle'}});
        })()`);
        await stable(`wrapped runtime failure at CSS zoom ${zoom}`);
        await evaluate(`(async () => {
            document.querySelector('.input-toggle').click(); await wait();
            await post({command: 'output-view-settings', settings: {outputLayout: 'sideBySide',
                runProfiles: [{id: 1, name: '运行'}]}});
        })()`);
        await stable(`collapsed input and side by side layout at CSS zoom ${zoom}`);
        await evaluate(`(async () => {
            document.querySelector('.input-toggle').click(); await wait();
            document.documentElement.style.zoom = '';
            await post({command: 'new-problem', problem: idleLayoutProblem});
        })()`);
        await stable(`restored normal zoom after ${zoom}`);
    }
    await viewport(720, 1000);
    await evaluate('wait()');
    console.log('Idle layout: scrollbar fallback and gutter, resize recovery, hidden font updates, DPI, CSS zoom and live result/layout states converge and remain stable for 30 frames.');
};
