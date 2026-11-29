import assert from 'node:assert/strict';
import test from 'node:test';
import {
    isFreshSubmissionRequest,
    UNATTEMPTED_SUBMISSION_WINDOW_MS,
} from '@cph/protocol';
import { isPreAttemptBlocked } from '../events';

test('an unattempted submission cannot start after its original command expires', () => {
    const createdAt = '2026-01-01T00:00:00.000Z';
    const start = Date.parse(createdAt);
    assert.equal(isFreshSubmissionRequest(createdAt, start), true);
    assert.equal(
        isFreshSubmissionRequest(
            createdAt,
            start + UNATTEMPTED_SUBMISSION_WINDOW_MS - 1,
        ),
        true,
    );
    assert.equal(
        isFreshSubmissionRequest(
            createdAt,
            start + UNATTEMPTED_SUBMISSION_WINDOW_MS,
        ),
        false,
    );
    assert.equal(
        isFreshSubmissionRequest(createdAt, start + 60 * 60_000),
        false,
    );
    assert.equal(isFreshSubmissionRequest(createdAt, start - 1), false);
    assert.equal(isFreshSubmissionRequest('invalid', start), false);
});

test('a pre-attempt user-action state cannot be resumed by a page reload', () => {
    const interrupted = {
        events: [{ state: 'needs_user_action' as const }],
    };
    assert.equal(isPreAttemptBlocked(interrupted), true);
    assert.equal(
        isPreAttemptBlocked({
            ...interrupted,
            attemptedAt: '2026-01-01T00:00:00Z',
        }),
        false,
    );
    assert.equal(
        isPreAttemptBlocked({ events: [{ state: 'submitted' as const }] }),
        false,
    );
});
