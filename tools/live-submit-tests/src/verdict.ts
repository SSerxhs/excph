import type { OjId, SubmissionEvent } from '@cph/protocol';
import { submissionStatusCode } from '@cph/protocol';
import type { ExpectedVerdict } from './types';

export const classifyEvent = (
    oj: OjId,
    event: SubmissionEvent,
): ExpectedVerdict | string =>
    submissionStatusCode({
        state: event.state,
        verdict: event.verdict,
        score: event.score,
        oj,
    });

export const matchesExpected = (
    actual: string,
    expected: ExpectedVerdict[],
): boolean => expected.includes(actual as ExpectedVerdict);

export const isUnsupportedLanguage = (event: SubmissionEvent): boolean => {
    const code = event.error?.code.toLowerCase() ?? '';
    const message = event.error?.message.toLowerCase() ?? '';
    return (
        code.includes('language') &&
        (code.includes('unsupported') || code.includes('unavailable'))
    ) || /does not support|不支持.*语言|language.*not.*available/.test(message);
};
