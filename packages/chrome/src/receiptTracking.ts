import type { SubmissionRequest } from '@cph/protocol';
import type { OjAdapter, SubmissionReceipt, SubmitContext } from './oj/types';

export type SubmissionReporter = (
    jobId: string,
    state: string,
    detail?: Record<string, unknown>,
) => void;

export const trackReceipt = async (
    adapter: OjAdapter,
    receipt: SubmissionReceipt,
    context: SubmitContext,
    report: SubmissionReporter,
): Promise<void> => {
    try {
        report(receipt.jobId, 'submitted', {
            submissionId: receipt.submissionId,
            detailUrl: receipt.detailUrl,
        });
        for await (const event of adapter.observe(receipt, context)) {
            report(receipt.jobId, event.state, event);
        }
    } catch (error) {
        // Keep the raw failure local for developer diagnostics; the user-facing
        // event must describe the confirmed submission accurately.
        void error;
        // Once a receipt exists, the OJ has accepted the submission. A status
        // endpoint failure may interrupt tracking, but it must never be shown
        // as submission failure or invite the user to submit the source again.
        report(receipt.jobId, 'submitted', {
            submissionId: receipt.submissionId,
            detailUrl: receipt.detailUrl,
            verdict: '已提交，结果跟踪暂时中断',
            error: {
                code: 'tracking_interrupted',
                message:
                    '浏览器暂时无法读取评测状态；提交已确认，不会重复提交。',
                retryable: true,
            },
        });
    }
};

export const submitAndTrackImmediateReceipt = async (
    adapter: OjAdapter,
    request: SubmissionRequest,
    context: SubmitContext,
    report: SubmissionReporter,
): Promise<boolean> => {
    const receipt = await adapter.submit(request, context);
    if (!receipt) return false;
    await trackReceipt(adapter, receipt, context, report);
    return true;
};
