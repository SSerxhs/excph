import test from 'node:test';
import assert from 'node:assert/strict';
import type { ParsedTask } from '@cph/protocol';
import { importParsedTask, localServiceErrorMessage } from '../taskImport';

const task: ParsedTask = {
    name: 'A + B Problem',
    group: '洛谷',
    url: 'https://www.luogu.com.cn/problem/P1001',
    interactive: false,
    memoryLimit: 128,
    timeLimit: 1000,
    tests: [{ input: '1 2', output: '3' }],
    testType: 'single',
    input: { type: 'stdin' },
    output: { type: 'stdout' },
    languages: { java: { mainClass: 'Main', taskClass: 'Main' } },
    batch: { id: 'P1001', size: 1 },
    cph: {
        schemaVersion: 1,
        oj: 'luogu',
        problemId: 'P1001',
        index: 'P1001',
        canonicalUrl: 'https://www.luogu.com.cn/problem/P1001',
        sourceUrl: 'https://www.luogu.com.cn/problem/P1001',
        parser: 'luogu',
        parsedAt: '2026-08-21T00:00:00.000Z',
    },
};

test('直接添加题目会把完整解析结果发送给本地 exCPH', async () => {
    let receivedUrl = '';
    let receivedBody = '';
    const fetcher = (async (
        url: string | URL | Request,
        init?: RequestInit,
    ) => {
        receivedUrl = String(url);
        receivedBody = String(init?.body);
        return { ok: true, status: 200 } as Response;
    }) as typeof fetch;

    const result = await importParsedTask(task, fetcher);

    assert.deepEqual(result, { ok: true, taskName: 'A + B Problem' });
    assert.equal(receivedUrl, 'http://127.0.0.1:27121/');
    assert.deepEqual(JSON.parse(receivedBody), task);
});

test('VS Code 未启动时返回中文错误', async () => {
    const fetcher = (async () => {
        throw new Error('connection refused');
    }) as typeof fetch;
    const result = await importParsedTask(task, fetcher);
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /无法发送题目/);
});

for (const [code, expected] of [
    ['activate_target_vscode_window', /激活.*VS Code/],
    ['open_a_folder_in_target_window', /打开文件夹/],
    ['batch_owner_closed', /没有转发到其他窗口/],
    ['no_vscode_windows', /没有可用/],
] as const) {
    test(`多窗口导入明确报告 ${code}`, async () => {
        const fetcher = (async () =>
            new Response(JSON.stringify({ error: code }), {
                status: 409,
                headers: { 'content-type': 'application/json' },
            })) as typeof fetch;
        const result = await importParsedTask(task, fetcher);
        assert.equal(result.ok, false);
        assert.match(result.error ?? '', expected);
        assert.match(localServiceErrorMessage(code) ?? '', expected);
    });
}

test('非 JSON 导入错误保留 HTTP 状态', async () => {
    const fetcher = (async () =>
        new Response('Unavailable', { status: 503 })) as typeof fetch;
    const result = await importParsedTask(task, fetcher);
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /503/);
});
