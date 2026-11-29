import {
    isTerminalState,
    type BrowserDiagnosticEntry,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';

export const submissionEventsForReplay = (
    request: SubmissionRequest,
    events: SubmissionEvent[],
): SubmissionEvent[] => {
    const ordered = [...events].sort(
        (left, right) => left.sequence - right.sequence,
    );
    if (ordered[0]?.state === 'dispatched') return ordered;

    // Older builds could overwrite the first persisted event while assigning
    // the newly-created tab id. Every active browser job has necessarily been
    // dispatched, so restore sequence 1 before replaying later events.
    if (!ordered[0] || ordered[0].sequence > 1) {
        ordered.unshift({
            protocolVersion: 1,
            jobId: request.jobId,
            sequence: 1,
            state: 'dispatched',
            timestamp: request.createdAt,
        });
    }
    return ordered;
};

export const shouldSkipSubmissionEvent = (
    previous: SubmissionEvent | undefined,
    state: SubmissionEvent['state'],
    detail: Partial<SubmissionEvent>,
): boolean => {
    if (!previous) return false;
    // Competing content-script instances can briefly coexist across an OJ
    // redirect. Once an exact terminal result is stored, a stale tracker must
    // not regress it to submitted/judging/failed.
    if (isTerminalState(previous.state) && previous.state !== state) {
        return true;
    }
    if (
        previous.state === 'judging' &&
        (state === 'submitted' || state === 'dispatched')
    ) {
        return true;
    }
    if (
        previous.state === 'submitted' &&
        state === 'submitted' &&
        previous.submissionId === detail.submissionId &&
        !detail.error
    ) {
        return true;
    }
    if (previous.state !== state) return false;
    return (
        previous.submissionId === detail.submissionId &&
        previous.verdict === detail.verdict &&
        previous.score === detail.score &&
        previous.testNumber === detail.testNumber &&
        previous.testTotal === detail.testTotal &&
        previous.timeMs === detail.timeMs &&
        previous.memoryBytes === detail.memoryBytes &&
        previous.error?.code === detail.error?.code &&
        previous.error?.message === detail.error?.message
    );
};

export const preserveSubmissionProgress = (
    previous: SubmissionEvent | undefined,
    detail: Partial<SubmissionEvent>,
): Partial<SubmissionEvent> => ({
    ...detail,
    testNumber: detail.testNumber ?? previous?.testNumber,
    testTotal: detail.testTotal ?? previous?.testTotal,
});

export const hasConfirmedSubmissionReceipt = (job: {
    events?: SubmissionEvent[];
    diagnosticTimeline?: BrowserDiagnosticEntry[];
}): boolean =>
    Boolean(job.events?.some((event) => event.submissionId)) ||
    Boolean(
        job.diagnosticTimeline?.some(
            (entry) =>
                entry.stage === 'tracking_started' &&
                entry.detail?.includes('submissionId='),
        ),
    );

export const shouldIgnoreSubmissionNavigationError = (
    chromeError: string,
    job: {
        events?: SubmissionEvent[];
        diagnosticTimeline?: BrowserDiagnosticEntry[];
    },
): boolean =>
    chromeError === 'net::ERR_ABORTED' && hasConfirmedSubmissionReceipt(job);

/** A pre-submit interruption needs a new explicit command, even after reload. */
export const isPreAttemptBlocked = (job: {
    attemptedAt?: string;
    events?: Array<Pick<SubmissionEvent, 'state'>>;
}): boolean =>
    !job.attemptedAt && job.events?.at(-1)?.state === 'needs_user_action';

/** Only an explicit login/challenge flow may interrupt the user's active tab. */
export const shouldActivateSubmissionTab = (
    state: SubmissionEvent['state'],
    errorCode?: string,
): boolean =>
    state === 'needs_user_action' && errorCode === 'user_action_required';
