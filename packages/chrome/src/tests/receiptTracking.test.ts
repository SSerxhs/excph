import test from 'node:test';
import assert from 'node:assert/strict';
import type { SubmissionRequest } from '@cph/protocol';
import type { OjAdapter, SubmitContext } from '../oj/types';
import {
    submitAndTrackImmediateReceipt,
    trackReceipt,
} from '../receiptTracking';

test('适配器直接返回评测记录编号时立即进入结果跟踪', async () => {
    const request = {
        protocolVersion: 1,
        jobId: 'luogu-receipt',
        oj: 'luogu',
        problem: {
            url: 'https://www.luogu.com.cn/problem/P1000',
            id: 'P1000',
        },
        language: 'cpp',
        sourceCode: 'int main(){}',
        sourceHash: 'hash',
        createdAt: new Date(0).toISOString(),
    } as SubmissionRequest;
    const adapter = {
        submit: async () => ({
            jobId: request.jobId,
            submissionId: '88001',
            detailUrl: 'https://www.luogu.com.cn/record/88001',
        }),
        observe: async function* () {
            yield {
                protocolVersion: 1 as const,
                jobId: request.jobId,
                state: 'judging' as const,
                submissionId: '88001',
            };
            yield {
                protocolVersion: 1 as const,
                jobId: request.jobId,
                state: 'accepted' as const,
                submissionId: '88001',
                verdict: 'AC',
            };
        },
    } as unknown as OjAdapter;
    const states: string[] = [];
    const handled = await submitAndTrackImmediateReceipt(
        adapter,
        request,
        {} as SubmitContext,
        (_jobId, state) => states.push(state),
    );
    assert.equal(handled, true);
    assert.deepEqual(states, ['submitted', 'judging', 'accepted']);
});

test('传统网页表单没有立即回执时继续等待页面跳转', async () => {
    const adapter = { submit: async () => null } as unknown as OjAdapter;
    const handled = await submitAndTrackImmediateReceipt(
        adapter,
        {} as SubmissionRequest,
        {} as SubmitContext,
        () => undefined,
    );
    assert.equal(handled, false);
});

test('取得评测记录编号后查询中断不会显示提交失败', async () => {
    const states: Array<{ state: string; detail?: Record<string, unknown> }> =
        [];
    const adapter = {
        observe: async function* () {
            throw new TypeError('Failed to fetch');
            yield {} as never;
        },
    } as unknown as OjAdapter;
    await trackReceipt(
        adapter,
        {
            jobId: 'confirmed-submission',
            submissionId: '78639140',
            detailUrl:
                'https://atcoder.jp/contests/practice/submissions/78639140',
        },
        {} as SubmitContext,
        (_jobId, state, detail) => states.push({ state, detail }),
    );
    assert.deepEqual(
        states.map((item) => item.state),
        ['submitted', 'submitted'],
    );
    assert.equal(
        (states[1]?.detail?.error as { code?: string })?.code,
        'tracking_interrupted',
    );
    assert.match(
        (states[1]?.detail?.error as { message?: string })?.message ?? '',
        /提交已确认/,
    );
});
