import type {
    LanguageId,
    LanguageOption,
    OjId,
    SubmissionEvent,
    SubmissionRequest,
} from '@cph/protocol';

export type SubmissionReceipt = {
    jobId: string;
    submissionId: string;
    detailUrl: string;
};

export type SubmitContext = {
    document: Document;
    location: Location;
    diagnostic?: (stage: string, detail?: string) => void;
    /** Recheck the owner's live authorization immediately before an OJ commit. */
    assertCanCommit?: () => Promise<void>;
};

export type LanguageCacheEntry = {
    signature: string;
    options: LanguageOption[];
    expiresAt: number;
};

export type AdapterPageFailure = {
    code: string;
    message: string;
    retryable: boolean;
    userAction?: boolean;
};

const LANGUAGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export const updateLanguageCache = (
    current: LanguageCacheEntry | undefined,
    options: LanguageOption[],
    now = Date.now(),
): LanguageCacheEntry => {
    const signature = JSON.stringify(options);
    if (current && current.signature === signature && current.expiresAt > now) {
        return current;
    }
    return { signature, options, expiresAt: now + LANGUAGE_CACHE_TTL_MS };
};

export interface OjAdapter {
    id: OjId;
    matches(url: URL): boolean;
    resolveSubmitUrl(request: SubmissionRequest): string;
    loadLanguages(context: SubmitContext): Promise<LanguageOption[]>;
    selectLanguage(
        language: LanguageId,
        options: LanguageOption[],
        preferences?: SubmissionRequest['languagePreferences'],
    ): LanguageOption | undefined;
    preflight?(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<AdapterPageFailure | null>;
    submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null>;
    findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null;
    recoverReceipt?(
        request: SubmissionRequest,
        context: SubmitContext,
        attemptedAt: string,
    ): Promise<SubmissionReceipt | null>;
    observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>>;
}
