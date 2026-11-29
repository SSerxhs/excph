import {
    isTerminalState,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import type { SubmissionReceipt } from './oj/types';

export const STALLED_SUBMISSION_REFRESH_MS = 2_000;
export const SUBMISSION_REFRESH_CHECK_INTERVAL_MS = 1_000;
export const MAX_STALLED_SUBMISSION_REFRESHES = 3;

export type SubmissionRefreshAttempt = {
    at: number;
    count: number;
};

export type SubmissionRefreshJob = {
    request: Pick<SubmissionRequest, 'jobId' | 'oj' | 'problem' | 'createdAt'>;
    tabId?: number;
    terminal?: boolean;
    events: SubmissionEvent[];
    resultRefresh?: SubmissionRefreshAttempt;
};

export type SubmissionRefreshPlan = {
    receipt: SubmissionReceipt;
    tabId: number;
    sequence: number;
    attempt: SubmissionRefreshAttempt;
};

export const stalledSubmissionRefreshPlan = (
    job: SubmissionRefreshJob | undefined,
    now: number,
): SubmissionRefreshPlan | undefined => {
    if (!job || job.terminal || job.tabId === undefined) return undefined;
    const last = job.events.at(-1);
    if (!last || !['submitted', 'judging'].includes(last.state))
        return undefined;
    if (job.events.some((event) => isTerminalState(event.state)))
        return undefined;
    const createdAt = Date.parse(job.request.createdAt);
    if (!Number.isFinite(createdAt) || now - createdAt >= 30 * 60_000)
        return undefined;
    const count = job.resultRefresh?.count ?? 0;
    if (count >= MAX_STALLED_SUBMISSION_REFRESHES) return undefined;

    let progressAt = createdAt;
    let signature = '';
    for (const event of job.events) {
        const next = JSON.stringify([
            event.state,
            event.submissionId,
            event.verdict,
            event.testNumber,
            event.testTotal,
            event.score,
            event.timeMs,
            event.memoryBytes,
        ]);
        if (next !== signature) {
            signature = next;
            progressAt = Date.parse(event.timestamp);
        }
    }
    if (
        !Number.isFinite(progressAt) ||
        now - Math.max(progressAt, job.resultRefresh?.at ?? 0) <
            STALLED_SUBMISSION_REFRESH_MS
    ) {
        return undefined;
    }
    const event = [...job.events]
        .reverse()
        .find((item) => item.submissionId && item.detailUrl);
    if (!event?.submissionId || !event.detailUrl) return undefined;
    const receipt = {
        jobId: job.request.jobId,
        submissionId: event.submissionId,
        detailUrl: event.detailUrl,
    };
    if (!isRefreshableResultUrl(job, receipt)) return undefined;
    return {
        receipt,
        tabId: job.tabId,
        sequence: last.sequence,
        attempt: { at: now, count: count + 1 },
    };
};

const isRefreshableResultUrl = (
    job: SubmissionRefreshJob,
    receipt: SubmissionReceipt,
): boolean => {
    let url: URL;
    let problem: URL;
    try {
        url = new URL(receipt.detailUrl);
        problem = new URL(job.request.problem.url);
    } catch {
        return false;
    }
    if (
        !/^https?:$/.test(url.protocol) ||
        url.origin !== problem.origin ||
        url.username ||
        url.password ||
        !/^\d+$/.test(receipt.submissionId)
    )
        return false;
    switch (job.request.oj) {
        case 'codeforces':
            return (
                /^(?:[^.]+\.)?codeforces\.com$/.test(url.hostname) &&
                /^\/(?:(?:contest|gym)\/\d+\/submission\/\d+|problemset\/submission\/\d+\/\d+)\/?$/.test(
                    url.pathname,
                ) &&
                url.pathname
                    .replace(/\/$/, '')
                    .endsWith(`/${receipt.submissionId}`)
            );
        case 'pta':
            return (
                url.hostname === 'pintia.cn' &&
                url.pathname ===
                    `/problem-sets/${job.request.problem.contestId}/exam/submissions/${receipt.submissionId}`
            );
        case 'hdu':
            return (
                url.hostname === 'acm.hdu.edu.cn' &&
                url.pathname === '/status.php' &&
                url.searchParams.get('pid') === job.request.problem.id &&
                url.searchParams.get('first') ===
                    String(Number(receipt.submissionId) + 1)
            );
        default:
            return false;
    }
};

type SubmissionRefreshTab = {
    id?: number;
    url?: string;
    pendingUrl?: string;
    status?: string;
};

export type SubmissionRefreshRuntime = {
    now(): number;
    getJob(jobId: string): Promise<SubmissionRefreshJob | undefined>;
    getTab(tabId: number): Promise<SubmissionRefreshTab>;
    reserve(jobId: string, plan: SubmissionRefreshPlan): Promise<boolean>;
    reload(tabId: number, options: { bypassCache: true }): Promise<void>;
    navigate(tabId: number, options: { url: string }): Promise<unknown>;
    diagnostic(jobId: string, stage: string, detail: string): Promise<void>;
};

export const refreshStalledSubmission = async (
    jobId: string,
    runtime: SubmissionRefreshRuntime,
): Promise<void> => {
    try {
        const job = await runtime.getJob(jobId);
        const plan = stalledSubmissionRefreshPlan(job, runtime.now());
        if (!plan || !job) return;
        const tab = await runtime.getTab(plan.tabId);
        if (
            tab.id !== plan.tabId ||
            !tab.url ||
            tab.pendingUrl ||
            tab.status !== 'complete'
        )
            return;
        const current = new URL(tab.url);
        const target = new URL(plan.receipt.detailUrl);
        if (current.origin !== target.origin) return;
        const exactPage =
            current.pathname === target.pathname &&
            current.search === target.search;
        const resultList =
            (job.request.oj === 'codeforces' &&
                /^\/(?:(?:contest|gym)\/\d+|problemset)\/(?:status|my)\/?$/.test(
                    current.pathname,
                )) ||
            (job.request.oj === 'hdu' && current.pathname === '/status.php');
        if (!exactPage && !resultList) return;
        // Reserve against the latest stored event so completion/cancellation
        // during the tab lookup cannot restart a finished tracker.
        if (!(await runtime.reserve(jobId, plan))) return;
        if (exactPage) {
            await runtime.reload(plan.tabId, { bypassCache: true });
        } else {
            await runtime.navigate(plan.tabId, { url: plan.receipt.detailUrl });
        }
        await runtime.diagnostic(
            jobId,
            'stalled_result_page_refreshed',
            `submissionId=${plan.receipt.submissionId};attempt=${plan.attempt.count};stallMs=${STALLED_SUBMISSION_REFRESH_MS}`,
        );
    } catch (error) {
        await runtime.diagnostic(
            jobId,
            'stalled_result_page_refresh_failed',
            error instanceof Error ? error.message : String(error),
        );
    }
};
