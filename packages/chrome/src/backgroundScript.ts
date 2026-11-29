import {
    PROTOCOL_VERSION,
    isFreshSubmissionRequest,
    UNATTEMPTED_SUBMISSION_WINDOW_MS,
    isTerminalState,
    submissionStatusCode,
    type ClientMessage,
    type BrowserDiagnostic,
    type BrowserDiagnosticEntry,
    type BrowserJobDiagnostic,
    type ServerMessage,
    type SubmissionEvent,
    type SubmissionRequest,
    type ContestReference,
} from '@cph/protocol';
import { getAdapter } from './oj';
import log from './log';
import { classifyDomesticOjNavigationError } from './network';
import {
    hasConfirmedSubmissionReceipt,
    isPreAttemptBlocked,
    preserveSubmissionProgress,
    shouldActivateSubmissionTab,
    shouldIgnoreSubmissionNavigationError,
    shouldSkipSubmissionEvent,
    submissionEventsForReplay,
} from './events';
import { installQojNativePollingThrottle } from './qojPolling';
import { readFreshPtaSubmissionResult } from './ptaPolling';
import {
    AUTOMATIC_SUBMISSION_TAB_ACTIVE,
    createSubmissionTab,
} from './submissionTab';
import { importParsedTask, localServiceErrorMessage } from './taskImport';
import { codeforcesProblemUrls } from './codeforcesContest';
import { allowedPdfStatementUrl } from './parser/pdfUrl';
import {
    contestPageReference,
    linkedContestProblems,
    nowcoderProblemUrls,
    type ContestProblemLink,
} from './contest';
import {
    refreshStalledSubmission,
    stalledSubmissionRefreshPlan,
    SUBMISSION_REFRESH_CHECK_INTERVAL_MS,
    type SubmissionRefreshAttempt,
    type SubmissionRefreshPlan,
} from './submissionRefresh';

const HTTP_ENDPOINT = 'http://127.0.0.1:27121';
const WS_ENDPOINT = 'ws://127.0.0.1:27121/cph-submit/ws';
const ACTIVE_JOBS_KEY = 'multiOjActiveJobs';
const SEQUENCES_KEY = 'multiOjSequences';
const LAST_TERMINAL_DIAGNOSTIC_KEY = 'multiOjLastTerminalDiagnostic';
const RESULT_REFRESH_KEY = 'multiOjResultRefreshAttempts';
const JOB_TTL_MS = 30 * 60 * 1000;
const OWNER_LEASE_MS = 45_000;
const MAX_JOB_DIAGNOSTIC_ENTRIES = 200;
const MAX_JOB_DIAGNOSTIC_DETAIL_LENGTH = 2_000;

type ActiveJob = {
    request: SubmissionRequest;
    tabId?: number;
    events: SubmissionEvent[];
    terminal?: boolean;
    attemptedAt?: string;
    userActionStagedAt?: string;
    trackingDiagnostic?: string;
    diagnosticTimeline?: BrowserDiagnosticEntry[];
    ptaExamId?: string;
    ptaApiBase?: string;
};
const navigationFailedTabs = new Set<number>();
const blockedBeforeAttemptJobs = new Set<string>();
const revokedJobIds = new Set<string>();

const isBlockedBeforeAttempt = (job: ActiveJob): boolean =>
    !job.attemptedAt &&
    (blockedBeforeAttemptJobs.has(job.request.jobId) ||
        isPreAttemptBlocked(job));

const isAuthorizedSubmissionAttempt = async (
    job: ActiveJob | undefined,
    tabId: number,
): Promise<boolean> => {
    const locallyAuthorized = () =>
        Boolean(
            job &&
            !job.terminal &&
            !revokedJobIds.has(job.request.jobId) &&
            job.tabId === tabId &&
            job.attemptedAt &&
            !navigationFailedTabs.has(tabId) &&
            isFreshSubmissionRequest(job.request.createdAt),
        );
    return (
        locallyAuthorized() &&
        (await requestOwnerCommitCheck(job!.request.jobId)) &&
        locallyAuthorized()
    );
};
let socket: WebSocket | null = null;
let reconnectTimer: number | undefined;
let attemptQueue: Promise<void> = Promise.resolve();
let startJobQueue: Promise<void> = Promise.resolve();
const attemptedJobs = new Map<string, string>();
const pendingCommitChecks = new Map<
    string,
    {
        jobId: string;
        owner: WebSocket;
        timer: number;
        resolve(ok: boolean): void;
    }
>();

const rejectPendingCommitChecks = (owner: WebSocket): void => {
    for (const [nonce, pending] of pendingCommitChecks) {
        if (pending.owner !== owner) continue;
        clearTimeout(pending.timer);
        pendingCommitChecks.delete(nonce);
        pending.resolve(false);
    }
};

const requestOwnerCommitCheck = (jobId: string): Promise<boolean> => {
    const owner = socket;
    if (!owner || owner.readyState !== WebSocket.OPEN)
        return Promise.resolve(false);
    const nonce = crypto.randomUUID();
    return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
            pendingCommitChecks.delete(nonce);
            resolve(false);
        }, 2_000) as unknown as number;
        pendingCommitChecks.set(nonce, { jobId, owner, timer, resolve });
        try {
            owner.send(
                JSON.stringify({
                    type: 'commit_check',
                    protocolVersion: PROTOCOL_VERSION,
                    jobId,
                    nonce,
                } satisfies ClientMessage),
            );
        } catch {
            clearTimeout(timer);
            pendingCommitChecks.delete(nonce);
            resolve(false);
        }
    });
};
let parseInProgress = false;
let parseDiagnostic: BrowserDiagnostic['parse'];
let lastOwnerMessageAt = 0;

const jobDiagnostic = (job: ActiveJob): BrowserJobDiagnostic => {
    const last = job.events?.[job.events.length - 1];
    return {
        jobId: job.request.jobId,
        oj: job.request.oj,
        problemId: job.request.problem.id,
        tabId: job.tabId,
        attemptedAt: job.attemptedAt,
        lastState: last?.state,
        lastSequence: last?.sequence,
        lastSubmissionId: last?.submissionId,
        trackingDiagnostic: job.trackingDiagnostic,
        diagnosticTimeline: job.diagnosticTimeline,
        lastError: last?.error
            ? {
                  code: last.error.code,
                  message: last.error.message.slice(0, 500),
                  retryable: last.error.retryable,
              }
            : undefined,
    };
};

const sendDiagnostic = async (): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const current = Object.values(jobs).map(jobDiagnostic);
    const lastTerminal = await storageGet<BrowserJobDiagnostic | null>(
        LAST_TERMINAL_DIAGNOSTIC_KEY,
        null,
    );
    if (
        lastTerminal &&
        !current.some((job) => job.jobId === lastTerminal.jobId)
    ) {
        current.push(lastTerminal);
    }
    const diagnostic: BrowserDiagnostic = {
        browserVersion: chrome.runtime.getManifest().version,
        timestamp: new Date().toISOString(),
        jobs: current,
        parse: parseDiagnostic,
    };
    send({ type: 'diagnostic', protocolVersion: PROTOCOL_VERSION, diagnostic });
};

const storageGet = async <T>(key: string, fallback: T): Promise<T> => {
    const value = await chrome.storage.local.get(key);
    return (value[key] as T | undefined) ?? fallback;
};

const storageSet = async (key: string, value: unknown): Promise<void> => {
    await chrome.storage.local.set({ [key]: value });
};

const setTrackingDiagnostic = async (
    jobId: string,
    value: string,
): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const job = jobs[jobId];
    if (!job) return;
    job.attemptedAt ??= attemptedJobs.get(jobId);
    const detail = value.slice(0, MAX_JOB_DIAGNOSTIC_DETAIL_LENGTH);
    const previous =
        job.diagnosticTimeline?.[job.diagnosticTimeline.length - 1];
    if (previous?.stage === 'background' && previous.detail === detail) return;
    job.trackingDiagnostic = detail;
    job.diagnosticTimeline = [
        ...(job.diagnosticTimeline ?? []),
        {
            timestamp: new Date().toISOString(),
            stage: 'background',
            detail,
        },
    ].slice(-MAX_JOB_DIAGNOSTIC_ENTRIES);
    await storageSet(ACTIVE_JOBS_KEY, jobs);
    await sendDiagnostic();
};

const appendJobDiagnostic = async (
    jobId: string,
    stage: string,
    detail?: string,
): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const job = jobs[jobId];
    if (!job) return;
    job.attemptedAt ??= attemptedJobs.get(jobId);
    const entry: BrowserDiagnosticEntry = {
        timestamp: new Date().toISOString(),
        stage: stage.slice(0, 100),
        detail: detail?.slice(0, MAX_JOB_DIAGNOSTIC_DETAIL_LENGTH),
    };
    const previous =
        job.diagnosticTimeline?.[job.diagnosticTimeline.length - 1];
    if (previous?.stage === entry.stage && previous.detail === entry.detail)
        return;
    job.trackingDiagnostic = entry.detail
        ? `${entry.stage}: ${entry.detail}`.slice(
              0,
              MAX_JOB_DIAGNOSTIC_DETAIL_LENGTH,
          )
        : entry.stage;
    job.diagnosticTimeline = [...(job.diagnosticTimeline ?? []), entry].slice(
        -MAX_JOB_DIAGNOSTIC_ENTRIES,
    );
    await storageSet(ACTIVE_JOBS_KEY, jobs);
    await sendDiagnostic();
};

const purgeExpiredJobs = async (): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const cutoff = Date.now() - JOB_TTL_MS;
    let changed = false;
    for (const [jobId, job] of Object.entries(jobs)) {
        const createdAt = Date.parse(job.request.createdAt);
        if (!Number.isFinite(createdAt) || createdAt > cutoff) continue;
        job.request.sourceCode = '';
        if (job.tabId)
            await chrome.tabs.remove(job.tabId).catch(() => undefined);
        delete jobs[jobId];
        attemptedJobs.delete(jobId);
        blockedBeforeAttemptJobs.delete(jobId);
        changed = true;
    }
    if (changed) await storageSet(ACTIVE_JOBS_KEY, jobs);
};

const submittedEvent = (job: ActiveJob): SubmissionEvent | undefined =>
    job.events
        ?.slice()
        .reverse()
        .find((event) => Boolean(event.submissionId));

const discardUnsubmittedJobsWithoutOwner = async (): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    let changed = false;
    for (const [jobId, job] of Object.entries(jobs)) {
        if (submittedEvent(job)) continue;
        job.request.sourceCode = '';
        if (job.tabId)
            await chrome.tabs.remove(job.tabId).catch(() => undefined);
        attemptedJobs.delete(job.request.jobId);
        blockedBeforeAttemptJobs.delete(jobId);
        delete jobs[jobId];
        changed = true;
    }
    if (changed) await storageSet(ACTIVE_JOBS_KEY, jobs);
};

const clearReconnectTimer = (): void => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
};

const waitForConnection = async (timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (socket?.readyState === WebSocket.OPEN) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return socket?.readyState === WebSocket.OPEN;
};

const connect = async (): Promise<void> => {
    await purgeExpiredJobs();
    if (socket && socket.readyState <= WebSocket.OPEN) return;
    const nextSocket = new WebSocket(WS_ENDPOINT);
    socket = nextSocket;
    nextSocket.onopen = async () => {
        if (socket !== nextSocket) return;
        clearReconnectTimer();
        lastOwnerMessageAt = Date.now();
        log('Multi-OJ websocket connected');
        const lastSequences = await storageGet<Record<string, number>>(
            SEQUENCES_KEY,
            {},
        );
        send({
            type: 'hello',
            protocolVersion: PROTOCOL_VERSION,
            lastSequences,
        });
        const jobs = await storageGet<Record<string, ActiveJob>>(
            ACTIVE_JOBS_KEY,
            {},
        );
        send({
            type: 'resume',
            protocolVersion: PROTOCOL_VERSION,
            jobs: Object.values(jobs)
                .filter((job) => Boolean(submittedEvent(job)))
                .map((job) => ({
                    request: job.request,
                    events: submissionEventsForReplay(
                        job.request,
                        job.events ?? [],
                    ),
                })),
        });
        await sendDiagnostic();
    };
    nextSocket.onmessage = (message) => {
        if (socket === nextSocket) {
            lastOwnerMessageAt = Date.now();
            void handleServerMessage(JSON.parse(message.data) as ServerMessage);
        }
    };
    nextSocket.onerror = () => nextSocket.close();
    nextSocket.onclose = () => {
        rejectPendingCommitChecks(nextSocket);
        if (socket !== nextSocket) return;
        socket = null;
        clearReconnectTimer();
        void discardUnsubmittedJobsWithoutOwner();
        reconnectTimer = setTimeout(
            () => void connect(),
            3000,
        ) as unknown as number;
    };
};

const send = (message: ClientMessage): void => {
    if (socket?.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(message));
};

const addCurrentTaskToVscode = async (): Promise<{
    ok: boolean;
    taskName?: string;
    error?: string;
}> => {
    const [tab] = await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
    });
    const contest = tab?.url ? contestPageReference(tab.url) : null;
    if (contest) {
        const parsedContest = await parseContest(contest, tab);
        if (!parsedContest.ok || !parsedContest.tasks)
            return { ok: false, error: parsedContest.error };
        for (const task of parsedContest.tasks) {
            const imported = await importParsedTask(task);
            if (!imported.ok) return imported;
        }
        return {
            ok: true,
            taskName: `${contest.oj} ${contest.contestId}（${parsedContest.tasks.length} 题）`,
        };
    }
    const parsed = await parseActiveTab();
    if (!parsed.ok || !parsed.task) return parsed;
    return importParsedTask(parsed.task);
};

const updateParseDiagnostic = async (
    state: NonNullable<BrowserDiagnostic['parse']>['state'],
    detail: Omit<
        NonNullable<BrowserDiagnostic['parse']>,
        'state' | 'timestamp'
    > = {},
): Promise<void> => {
    parseDiagnostic = {
        state,
        ...detail,
        timestamp: new Date().toISOString(),
    };
    await sendDiagnostic();
};

const setParseBadge = async (
    text: string,
    color: string,
    title: string,
): Promise<void> => {
    await Promise.all([
        chrome.action.setBadgeBackgroundColor({ color }),
        chrome.action.setBadgeText({ text }),
        chrome.action.setTitle({ title }),
    ]);
};

const withTimeout = async <T>(
    promise: Promise<T>,
    milliseconds: number,
    message: string,
): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<T>((_resolve, reject) => {
                timer = setTimeout(
                    () => reject(new Error(message)),
                    milliseconds,
                );
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
};

const submitYosupoInMainWorld = async (
    tabId: number,
    request: SubmissionRequest,
    language: string,
): Promise<{
    ok: boolean;
    status: number;
    submissionId?: string;
    needsUserAction?: boolean;
    error?: string;
    diagnostic?: string;
}> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (input: {
            problem: string;
            language: string;
            sourceCode: string;
            deadlineAt: number;
        }) => {
            type FirebaseUser = {
                stsTokenManager?: {
                    accessToken?: unknown;
                    expirationTime?: unknown;
                };
            };
            const firebaseUser = (value: unknown): FirebaseUser | undefined => {
                if (!value || typeof value !== 'object') return undefined;
                const record = value as Record<string, unknown>;
                const nested = record.value;
                const candidate =
                    nested && typeof nested === 'object'
                        ? (nested as Record<string, unknown>)
                        : record;
                return candidate.stsTokenManager
                    ? (candidate as FirebaseUser)
                    : undefined;
            };
            const fromLocalStorage = (): FirebaseUser | undefined => {
                for (let index = 0; index < localStorage.length; index += 1) {
                    const key = localStorage.key(index) ?? '';
                    if (!key.startsWith('firebase:authUser:')) continue;
                    try {
                        const user = firebaseUser(
                            JSON.parse(localStorage.getItem(key) ?? ''),
                        );
                        if (user) return user;
                    } catch {
                        // Continue to the browser's normal IndexedDB storage.
                    }
                }
                return undefined;
            };
            const fromIndexedDb = async (): Promise<
                FirebaseUser | undefined
            > => {
                // Opening an absent IndexedDB database would create an empty
                // version-1 database and could race Firebase's own schema
                // initialization. Chrome 116+ exposes databases(), so only
                // inspect the store after the page has created it.
                if (typeof indexedDB.databases !== 'function') return undefined;
                const databases = await indexedDB.databases();
                if (
                    !databases.some(
                        (database) =>
                            database.name === 'firebaseLocalStorageDb',
                    )
                ) {
                    return undefined;
                }
                return new Promise((resolve) => {
                    const open = indexedDB.open('firebaseLocalStorageDb');
                    open.onerror = () => resolve(undefined);
                    open.onsuccess = () => {
                        const db = open.result;
                        if (
                            !db.objectStoreNames.contains(
                                'firebaseLocalStorage',
                            )
                        ) {
                            db.close();
                            resolve(undefined);
                            return;
                        }
                        const transaction = db.transaction(
                            'firebaseLocalStorage',
                            'readonly',
                        );
                        const getAll = transaction
                            .objectStore('firebaseLocalStorage')
                            .getAll();
                        getAll.onerror = () => {
                            db.close();
                            resolve(undefined);
                        };
                        getAll.onsuccess = () => {
                            const user = (getAll.result as unknown[])
                                .map(firebaseUser)
                                .find(Boolean);
                            db.close();
                            resolve(user);
                        };
                    };
                });
            };
            let token = '';
            for (let attempt = 0; attempt < 40; attempt += 1) {
                const user = fromLocalStorage() ?? (await fromIndexedDb());
                const accessToken = user?.stsTokenManager?.accessToken;
                const expiration = Number(
                    user?.stsTokenManager?.expirationTime,
                );
                if (
                    typeof accessToken === 'string' &&
                    accessToken &&
                    (!Number.isFinite(expiration) ||
                        expiration > Date.now() + 30_000)
                ) {
                    token = accessToken;
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, 250));
            }
            if (!token) {
                return {
                    ok: false,
                    status: 401,
                    error: 'Library Checker 页面没有提供提交所需的临时令牌。',
                };
            }
            try {
                if (Date.now() >= input.deadlineAt) {
                    return {
                        ok: false,
                        status: 0,
                        error: '提交准备已超时，请在 VS Code 中重新提交。',
                    };
                }
                const response = await fetch(
                    'https://v3.api.judge.yosupo.jp/submit',
                    {
                        method: 'POST',
                        cache: 'no-store',
                        headers: {
                            authorization: `Bearer ${token}`,
                            'content-type': 'application/json',
                        },
                        body: JSON.stringify({
                            problem: input.problem,
                            source: input.sourceCode,
                            lang: input.language,
                            tle_knockout: true,
                        }),
                    },
                );
                const raw = await response.text();
                let payload: Record<string, unknown> = {};
                try {
                    payload = JSON.parse(raw) as Record<string, unknown>;
                } catch {
                    payload = { message: raw.slice(0, 300) };
                }
                const id = payload.id;
                const submissionId =
                    typeof id === 'number' && Number.isSafeInteger(id)
                        ? String(id)
                        : typeof id === 'string' && /^\d+$/.test(id)
                          ? id
                          : undefined;
                const errorValue = payload.message ?? payload.error;
                return {
                    ok: response.ok && Boolean(submissionId),
                    status: response.status,
                    submissionId,
                    error:
                        typeof errorValue === 'string'
                            ? errorValue.slice(0, 500)
                            : response.ok
                              ? undefined
                              : `Library Checker API 返回状态码 ${response.status}。`,
                };
            } catch (error) {
                return {
                    ok: false,
                    status: 0,
                    error:
                        error instanceof Error
                            ? error.message
                            : 'Library Checker 页面提交请求失败。',
                };
            }
        },
        args: [
            {
                problem: request.problem.id,
                language,
                sourceCode: request.sourceCode,
                deadlineAt:
                    Date.parse(request.createdAt) +
                    UNATTEMPTED_SUBMISSION_WINDOW_MS,
            },
        ],
    });
    return (
        results[0]?.result ?? {
            ok: false,
            status: 0,
            error: 'Library Checker 页面没有返回提交结果。',
        }
    );
};

const submitKattisInMainWorld = async (
    tabId: number,
    request: SubmissionRequest,
    language: string,
): Promise<{
    ok: boolean;
    status: number;
    submissionId?: string;
    detailUrl?: string;
    needsUserAction?: boolean;
    error?: string;
}> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (input: {
            problem: string;
            language: string;
            sourceCode: string;
            deadlineAt: number;
        }) => {
            const container = document.querySelector<HTMLElement>(
                '#editor-container[data-problem-name][data-submit-url]',
            );
            const select = document.querySelector<HTMLSelectElement>(
                '#editor_languages_list',
            );
            const option = Array.from(select?.options ?? []).find(
                (candidate) => candidate.value === input.language,
            );
            if (
                !container ||
                container.dataset.maySubmit !== 'true' ||
                container.dataset.problemName !== input.problem
            ) {
                return {
                    ok: false,
                    status: 401,
                    error: 'Kattis 页面没有提供当前题目的提交上下文。',
                };
            }
            if (!option || !container.dataset.submitUrl) {
                return {
                    ok: false,
                    status: 0,
                    error: 'Kattis 页面语言列表或提交地址已经变化。',
                };
            }
            const defaultName = option.dataset.defaultName || 'main';
            const extension = option.dataset.defaultExtension || 'txt';
            const filename = `${defaultName}.${extension}`;
            const entryPoint = option.dataset.entryPointName ?? 'None';
            const mainclass = entryPoint === 'None' ? '' : filename;
            try {
                if (Date.now() >= input.deadlineAt) {
                    return {
                        ok: false,
                        status: 0,
                        error: '提交准备已超时，请在 VS Code 中重新提交。',
                    };
                }
                const response = await fetch(container.dataset.submitUrl, {
                    method: 'POST',
                    mode: 'same-origin',
                    cache: 'no-cache',
                    credentials: 'same-origin',
                    headers: {
                        accept: 'application/json',
                        'content-type': 'application/json',
                    },
                    body: JSON.stringify({
                        files: [
                            {
                                filename,
                                code: input.sourceCode,
                                id: 0,
                                session: null,
                            },
                        ],
                        language: input.language,
                        mainclass,
                        problem: input.problem,
                    }),
                });
                const raw = await response.text();
                let payload: Record<string, unknown> = {};
                try {
                    payload = JSON.parse(raw) as Record<string, unknown>;
                } catch {
                    payload = { error: raw.slice(0, 500) };
                }
                const successUrl =
                    typeof payload.success_url === 'string'
                        ? new URL(payload.success_url, location.href)
                        : undefined;
                const submissionId = successUrl?.pathname.match(
                    /^\/submissions\/(\d+)\/?$/,
                )?.[1];
                const messages = Array.isArray(payload.error_messages)
                    ? payload.error_messages
                          .filter(
                              (value): value is string =>
                                  typeof value === 'string',
                          )
                          .join('\n')
                    : typeof payload.error === 'string'
                      ? payload.error
                      : undefined;
                return {
                    ok:
                        response.ok &&
                        payload.success === true &&
                        Boolean(submissionId),
                    status: response.status,
                    submissionId,
                    detailUrl:
                        submissionId && successUrl
                            ? successUrl.href
                            : undefined,
                    error:
                        messages ||
                        (response.ok && payload.success === true
                            ? 'Kattis 成功响应中没有精确评测记录编号。'
                            : undefined),
                };
            } catch (error) {
                return {
                    ok: false,
                    status: 0,
                    error:
                        error instanceof Error
                            ? error.message
                            : 'Kattis 页面提交请求失败。',
                };
            }
        },
        args: [
            {
                problem: request.problem.id,
                language,
                sourceCode: request.sourceCode,
                deadlineAt:
                    Date.parse(request.createdAt) +
                    UNATTEMPTED_SUBMISSION_WINDOW_MS,
            },
        ],
    });
    return (
        results[0]?.result ?? {
            ok: false,
            status: 0,
            error: 'Kattis 页面没有返回提交结果。',
        }
    );
};

const submitNowcoderPracticeInMainWorld = async (
    tabId: number,
    request: SubmissionRequest,
    languageValue: string,
    languageLabel: string,
): Promise<{
    ok: boolean;
    clicked?: boolean;
    needsUserAction?: boolean;
    error?: string;
    diagnostic?: Record<string, unknown>;
}> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (input: {
            uuid: string;
            languageValue: string;
            languageLabel: string;
            sourceCode: string;
            deadlineAt: number;
        }) => {
            const safeDiagnostic = () => ({
                pathname: location.pathname,
                editorType: document.querySelector('.monaco-editor')
                    ? 'monaco'
                    : document.querySelector('.CodeMirror')
                      ? 'codemirror'
                      : document.querySelector('textarea')
                        ? 'textarea'
                        : 'none',
                languageControl: Boolean(
                    document.querySelector(
                        '.monaco-toolbar-left .el-select, .monaco-toolbar-left .select, .btn-language',
                    ),
                ),
                languageOptions: Array.from(
                    document.querySelectorAll<HTMLElement>(
                        '.el-select-dropdown__item, [role="option"], .language-list li, .language-list .lang-option-item',
                    ),
                )
                    .map((element) => element.textContent?.trim() ?? '')
                    .filter(Boolean)
                    .slice(0, 20),
                submitButton: Array.from(
                    document.querySelectorAll<HTMLElement>(
                        '.submit-btn, .js-submit-code, button',
                    ),
                )
                    .map((element) => element.textContent?.trim() ?? '')
                    .filter((text) => /提交|submit/i.test(text))
                    .slice(0, 4),
                loginState: (window as typeof window & { isLogin?: boolean })
                    .isLogin,
                apiStage: (() => {
                    const capture = (
                        window as typeof window & {
                            __cphNowcoderCapture?: {
                                receipt?: unknown;
                                results?: Record<string, unknown>;
                            };
                        }
                    ).__cphNowcoderCapture;
                    if (!capture) return 'capture_missing';
                    if (capture.receipt) return 'submission_received';
                    if (Object.keys(capture.results ?? {}).length > 0)
                        return 'status_received';
                    return 'capture_armed';
                })(),
            });
            if (
                location.pathname.toLowerCase() !==
                `/practice/${input.uuid}`.toLowerCase()
            ) {
                return {
                    ok: false,
                    error: '牛客题霸提交页与当前题目不一致。',
                    diagnostic: safeDiagnostic(),
                };
            }
            const pageWindow = window as typeof window & {
                isLogin?: boolean;
                monaco?: {
                    editor?: {
                        getModels?(): Array<{
                            uri: { toString(): string };
                            setValue(value: string): void;
                            getValue(): string;
                        }>;
                        getEditors?(): Array<{
                            getDomNode?(): HTMLElement | null;
                            getModel?(): {
                                uri: { toString(): string };
                                setValue(value: string): void;
                                getValue(): string;
                            } | null;
                        }>;
                    };
                };
                monacoEditor?: { currentModelUri?: string };
            };
            const sleep = (milliseconds: number) =>
                new Promise((resolve) => setTimeout(resolve, milliseconds));
            const languageControl = document.querySelector<HTMLElement>(
                '.monaco-toolbar-left .el-select, .monaco-toolbar-left .select, .btn-language',
            );
            if (!languageControl) {
                return {
                    ok: false,
                    error: '没有找到牛客题霸语言控件。',
                    diagnostic: safeDiagnostic(),
                };
            }
            const selectedLanguage = () =>
                (
                    languageControl.querySelector<HTMLInputElement>('input')
                        ?.value ??
                    languageControl.textContent ??
                    ''
                ).trim();
            if (selectedLanguage() !== input.languageLabel) {
                languageControl.click();
                let option: HTMLElement | undefined;
                for (let attempt = 0; attempt < 30 && !option; attempt += 1) {
                    await sleep(100);
                    option = Array.from(
                        document.querySelectorAll<HTMLElement>(
                            '.monaco-toolbar-left .language-list .lang-option-item, .monaco-toolbar-left .language-list [role="option"], .language-select .lang-option-item, .language-select [role="option"], .el-select-dropdown__item, [role="option"], .language-list li',
                        ),
                    ).find((element) => {
                        const text = element.textContent?.trim() ?? '';
                        const value =
                            element.dataset.value ??
                            element.getAttribute('value') ??
                            '';
                        return (
                            (text === input.languageLabel ||
                                value === input.languageValue) &&
                            !element.classList.contains('is-disabled') &&
                            element.getAttribute('aria-disabled') !== 'true'
                        );
                    });
                }
                if (!option) {
                    return {
                        ok: false,
                        error: `牛客题霸页面没有可选择的 ${input.languageLabel}。`,
                        diagnostic: safeDiagnostic(),
                    };
                }
                (
                    option.closest<HTMLElement>(
                        '[role="option"], li, .option, [class*="option-item"]',
                    ) ?? option
                ).click();
                await sleep(100);
            }
            const models = pageWindow.monaco?.editor?.getModels?.() ?? [];
            const currentUri = pageWindow.monacoEditor?.currentModelUri;
            const visibleEditors = (
                pageWindow.monaco?.editor?.getEditors?.() ?? []
            ).filter((editor) => {
                const node = editor.getDomNode?.();
                if (!node?.isConnected || !node.closest('.code-editor'))
                    return false;
                const style = getComputedStyle(node);
                return (
                    style.display !== 'none' && style.visibility !== 'hidden'
                );
            });
            const editorModel =
                visibleEditors.length === 1
                    ? (visibleEditors[0].getModel?.() ?? undefined)
                    : undefined;
            type SourceModel = {
                uri: { toString(): string };
                setValue(value: string): void;
                getValue(): string;
            };
            type VueEditorComponent = {
                editor?: {
                    getModel?(): SourceModel | null;
                    setValue?(value: string): void;
                    getValue?(): string;
                };
                editorApi?: {
                    editor?: { getModel?(): SourceModel | null };
                    setValue?(value: string): void;
                    getValue?(): string;
                };
                setValue?(value: string): void;
                getValue?(): string;
                // The current Nowcoder editor component deliberately wraps
                // Monaco behind valCode(value?). It no longer exposes the
                // global window.monaco object on production pages.
                valCode?(value?: string): string | void;
                $children?: VueEditorComponent[];
                $parent?: VueEditorComponent;
                $refs?: Record<string, VueEditorComponent | HTMLElement>;
            };
            const editorRoot = document.querySelector('.code-editor') as
                (HTMLElement & { __vue__?: VueEditorComponent }) | null;
            const componentQueue: VueEditorComponent[] = editorRoot?.__vue__
                ? [editorRoot.__vue__]
                : [];
            const visited = new Set<VueEditorComponent>();
            let vueBridge:
                | {
                      setValue(value: string): void;
                      getValue(): string | undefined;
                  }
                | undefined;
            let vueEditor: SourceModel | undefined;
            while (componentQueue.length > 0 && visited.size < 80) {
                const component = componentQueue.shift()!;
                if (visited.has(component)) continue;
                visited.add(component);
                const candidateModel =
                    component.editor?.getModel?.() ??
                    component.editorApi?.editor?.getModel?.() ??
                    undefined;
                if (candidateModel) {
                    vueEditor = candidateModel;
                    break;
                }
                if (!vueBridge && typeof component.valCode === 'function') {
                    vueBridge = {
                        setValue: (value) => component.valCode!(value),
                        getValue: () => {
                            const value = component.valCode!();
                            return typeof value === 'string'
                                ? value
                                : undefined;
                        },
                    };
                } else if (
                    !vueBridge &&
                    typeof component.editorApi?.setValue === 'function' &&
                    typeof component.editorApi.getValue === 'function'
                ) {
                    vueBridge = {
                        setValue: (value) =>
                            component.editorApi!.setValue!(value),
                        getValue: () => component.editorApi!.getValue!(),
                    };
                } else if (
                    !vueBridge &&
                    typeof component.editor?.setValue === 'function' &&
                    typeof component.editor.getValue === 'function'
                ) {
                    vueBridge = {
                        setValue: (value) => component.editor!.setValue!(value),
                        getValue: () => component.editor!.getValue!(),
                    };
                } else if (
                    !vueBridge &&
                    typeof component.setValue === 'function' &&
                    typeof component.getValue === 'function'
                ) {
                    vueBridge = {
                        setValue: (value) => component.setValue!(value),
                        getValue: () => component.getValue!(),
                    };
                }
                componentQueue.push(...(component.$children ?? []));
                if (component.$parent) componentQueue.push(component.$parent);
                for (const value of Object.values(component.$refs ?? {})) {
                    if (
                        value &&
                        typeof value === 'object' &&
                        '$children' in value
                    )
                        componentQueue.push(value as VueEditorComponent);
                }
            }
            const model =
                editorModel ??
                vueEditor ??
                models.find(
                    (candidate) => candidate.uri.toString() === currentUri,
                ) ??
                (models.length === 1 ? models[0] : undefined);
            if (!model && !vueBridge) {
                return {
                    ok: false,
                    error: '检测到牛客新编辑器，但无法确认当前源码模型；为避免提交空代码，已停止。',
                    diagnostic: safeDiagnostic(),
                };
            }
            if (model) model.setValue(input.sourceCode);
            else vueBridge!.setValue(input.sourceCode);
            await sleep(0);
            const writtenValue = model
                ? model.getValue()
                : vueBridge?.getValue();
            if (
                writtenValue?.replace(/\r\n?/g, '\n') !==
                input.sourceCode.replace(/\r\n?/g, '\n')
            ) {
                return {
                    ok: false,
                    error: '牛客题霸源码写入校验失败，已停止提交。',
                    diagnostic: safeDiagnostic(),
                };
            }
            const submit = Array.from(
                document.querySelectorAll<HTMLElement>(
                    '.submit-btn, .js-submit-code',
                ),
            ).find((element) =>
                /^(?:提交|提交代码|保存并提交|提交并保存|submit)$/i.test(
                    element.textContent?.trim() ?? '',
                ),
            );
            if (!submit || submit.classList.contains('disabled')) {
                return {
                    ok: false,
                    error: '没有找到可用的牛客题霸官方提交按钮。',
                    diagnostic: safeDiagnostic(),
                };
            }
            if (Date.now() >= input.deadlineAt) {
                return {
                    ok: false,
                    error: '提交准备已超时，请在 VS Code 中重新提交。',
                    diagnostic: safeDiagnostic(),
                };
            }
            submit.click();
            return { ok: true, clicked: true, diagnostic: safeDiagnostic() };
        },
        args: [
            {
                uuid: request.problem.id,
                languageValue,
                languageLabel,
                sourceCode: request.sourceCode,
                deadlineAt:
                    Date.parse(request.createdAt) +
                    UNATTEMPTED_SUBMISSION_WINDOW_MS,
            },
        ],
    });
    return (
        results[0]?.result ?? {
            ok: false,
            error: '牛客题霸页面没有返回提交诊断。',
        }
    );
};

const submitNowcoderInMainWorld = async (
    tabId: number,
    request: SubmissionRequest,
    languageLabel: string,
): Promise<{
    ok: boolean;
    status: number;
    submissionId?: string;
    detailUrl?: string;
    needsUserAction?: boolean;
    error?: string;
}> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (input: {
            contestId?: string;
            problemIndex?: string;
            languageLabel: string;
            sourceCode: string;
            deadlineAt: number;
        }) => {
            const page = window as typeof window & {
                isLogin?: boolean;
                pageInfo?: { contestId?: string };
            };
            let captureStage = 'page-check';
            const diagnostic = (): string => {
                const languageLabels = Array.from(
                    document.querySelectorAll<HTMLElement>(
                        '#jsCodeEditor .subject-eidt-header .btn-group ul.dropdown-menu li, #jsCodeEditor [role="option"]',
                    ),
                )
                    .map((element) => element.textContent?.trim() ?? '')
                    .filter(Boolean)
                    .slice(0, 8)
                    .map((label) => label.slice(0, 40));
                const button = document.querySelector<HTMLElement>(
                    '#jsCodeEditor .btn-submit, .answer-module .btn-submit, .workbench .btn-submit, button.btn-submit',
                );
                const editor = document.querySelector('.CodeMirror')
                    ? 'codemirror'
                    : document.querySelector('.monaco-editor')
                      ? 'monaco'
                      : document.querySelector('#jsCodeEditor textarea')
                        ? 'textarea'
                        : 'none';
                const buttonSummary = button
                    ? `${button.tagName.toLowerCase()}.${Array.from(button.classList).slice(0, 4).join('.')}:${(button.textContent?.trim() ?? '').slice(0, 40)}`
                    : 'none';
                return [
                    `path=${location.pathname.slice(0, 160)}`,
                    `editor=${editor}`,
                    `languages=${languageLabels.length}[${languageLabels.join('|')}]`,
                    `submit=${buttonSummary}`,
                    `stage=${captureStage}`,
                ].join(';');
            };
            if (
                input.contestId &&
                String(page.pageInfo?.contestId ?? '') !== input.contestId
            ) {
                return {
                    ok: false,
                    status: 0,
                    error: '牛客页面中的比赛与当前提交任务不一致。',
                    diagnostic: diagnostic(),
                };
            }
            const pathProblem = location.pathname.match(
                /^\/acm\/contest\/\d+\/([^/]+)/i,
            )?.[1];
            if (
                input.problemIndex &&
                pathProblem?.toLowerCase() !== input.problemIndex.toLowerCase()
            ) {
                return {
                    ok: false,
                    status: 0,
                    error: '牛客页面中的题目与当前提交任务不一致。',
                    diagnostic: diagnostic(),
                };
            }

            captureStage = 'wait-editor';
            let codeMirror:
                | {
                      getValue(): string;
                      setValue(value: string): void;
                      save?(): void;
                  }
                | undefined;
            let submitButton: HTMLElement | null = null;
            for (let attempt = 0; attempt < 60; attempt += 1) {
                const host = document.querySelector('.CodeMirror') as
                    (Element & { CodeMirror?: typeof codeMirror }) | null;
                codeMirror = host?.CodeMirror;
                submitButton = document.querySelector<HTMLElement>(
                    '#jsCodeEditor .btn-submit, .answer-module .btn-submit, .workbench .btn-submit, button.btn-submit',
                );
                if (codeMirror && submitButton) break;
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            if (!codeMirror || !submitButton) {
                return {
                    ok: false,
                    status: 0,
                    error: '牛客源码编辑器尚未加载完成，请刷新题目页后重试。',
                    diagnostic: diagnostic(),
                };
            }

            const trigger = document.querySelector<HTMLElement>(
                '#jsCodeEditor .subject-eidt-header .btn-group button.dropdown-toggle, .subject-eidt-header .btn-group button.dropdown-toggle',
            );
            if (trigger) {
                captureStage = 'select-language';
                trigger.click();
                await new Promise((resolve) => setTimeout(resolve, 0));
                const wanted = input.languageLabel.trim().toLowerCase();
                const option = Array.from(
                    document.querySelectorAll<HTMLElement>(
                        '#jsCodeEditor .subject-eidt-header .btn-group ul.dropdown-menu li, .subject-eidt-header .btn-group ul.dropdown-menu li',
                    ),
                ).find(
                    (element) =>
                        element.textContent?.trim().toLowerCase() === wanted,
                );
                if (!option) {
                    return {
                        ok: false,
                        status: 0,
                        error: '牛客页面语言列表已变化，无法选择目标语言。',
                        diagnostic: diagnostic(),
                    };
                }
                option.click();
            }

            captureStage = 'write-editor';
            const canonical = (value: string): string =>
                value.replace(/\r\n?/g, '\n');
            codeMirror.setValue(input.sourceCode);
            codeMirror.save?.();
            if (
                canonical(codeMirror.getValue()) !== canonical(input.sourceCode)
            ) {
                return {
                    ok: false,
                    status: 0,
                    error: '牛客源码编辑器没有接受待提交代码。',
                    diagnostic: diagnostic(),
                };
            }

            const originalFetch = window.fetch;
            const originalOpen = XMLHttpRequest.prototype.open;
            const originalSend = XMLHttpRequest.prototype.send;
            let lastStatus = 0;
            let lastError = '';
            let submissionId = '';
            const isSubmitUrl = (value: string): boolean =>
                /\/(?:nccommon\/)?submit_cd(?:[?#]|$)/.test(
                    new URL(value, location.href).href,
                );
            const captureState = (
                window as typeof window & {
                    __cphNowcoderCapture?: {
                        receipt?: { submissionId?: string };
                    };
                }
            ).__cphNowcoderCapture;
            // The document-start bridge may contain an earlier manual
            // submission from this tab. Clear only its receipt before this
            // one official click so it can never be mistaken for this job.
            if (captureState) delete captureState.receipt;
            const accept = (raw: unknown): void => {
                let payload: Record<string, unknown>;
                try {
                    payload =
                        typeof raw === 'string'
                            ? (JSON.parse(raw) as Record<string, unknown>)
                            : ((raw ?? {}) as Record<string, unknown>);
                } catch {
                    return;
                }
                const data = payload.data;
                const nested =
                    data && typeof data === 'object'
                        ? (data as Record<string, unknown>)
                        : undefined;
                const value =
                    nested?.submissionId ??
                    nested?.submitId ??
                    nested?.id ??
                    payload.submissionId ??
                    payload.submitId ??
                    payload.id ??
                    data;
                if (
                    (typeof value === 'string' || typeof value === 'number') &&
                    /^\d+$/.test(String(value))
                ) {
                    submissionId = String(value);
                }
                const code = Number(payload.code);
                if (Number.isFinite(code)) lastStatus = code;
                const message = payload.msg ?? payload.message;
                if (typeof message === 'string')
                    lastError = message.slice(0, 500);
            };
            window.fetch = async (...args) => {
                const response = await originalFetch(...args);
                const request = args[0];
                const url =
                    typeof request === 'string'
                        ? request
                        : request instanceof URL
                          ? request.href
                          : request.url;
                if (isSubmitUrl(url)) {
                    void response
                        .clone()
                        .text()
                        .then(accept)
                        .catch(() => undefined);
                }
                return response;
            };
            XMLHttpRequest.prototype.open = function (
                method: string,
                url: string | URL,
                ...rest: unknown[]
            ) {
                const request = this as XMLHttpRequest & {
                    __cphNowcoderSubmit?: boolean;
                };
                request.__cphNowcoderSubmit =
                    method.toUpperCase() === 'POST' && isSubmitUrl(String(url));
                return originalOpen.call(
                    this,
                    method,
                    url,
                    rest.length > 0 ? (rest[0] as boolean) : true,
                    rest[1] as string | undefined,
                    rest[2] as string | undefined,
                );
            };
            XMLHttpRequest.prototype.send = function (
                body?: Document | XMLHttpRequestBodyInit | null,
            ) {
                const request = this as XMLHttpRequest & {
                    __cphNowcoderSubmit?: boolean;
                };
                if (request.__cphNowcoderSubmit) {
                    this.addEventListener(
                        'load',
                        () => {
                            try {
                                accept(this.responseText);
                            } catch {
                                // A binary/non-text response cannot be a JSON receipt.
                            }
                        },
                        { once: true },
                    );
                }
                return originalSend.call(this, body);
            };
            try {
                captureStage = 'capture-armed';
                if (Date.now() >= input.deadlineAt) {
                    return {
                        ok: false,
                        status: 0,
                        error: '提交准备已超时，请在 VS Code 中重新提交。',
                        diagnostic: diagnostic(),
                    };
                }
                submitButton.click();
                captureStage = 'clicked-waiting-receipt';
                for (
                    let attempt = 0;
                    attempt < 300 && !submissionId;
                    attempt += 1
                ) {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                    const capturedId = captureState?.receipt?.submissionId;
                    if (capturedId && /^\d+$/.test(capturedId)) {
                        submissionId = capturedId;
                    }
                }
            } finally {
                window.fetch = originalFetch;
                XMLHttpRequest.prototype.open = originalOpen;
                XMLHttpRequest.prototype.send = originalSend;
            }
            if (!submissionId) {
                const text = document.body.innerText;
                submissionId =
                    text.match(
                        /(?:本次提交\s*id|submission\s*id)\s*[:：]?\s*(\d+)/i,
                    )?.[1] ?? '';
            }
            if (!submissionId) {
                return {
                    ok: false,
                    status: lastStatus,
                    needsUserAction: lastStatus === 1125,
                    error:
                        lastStatus === 1125
                            ? '请在当前牛客标签页完成提交频率验证。'
                            : lastError || '牛客没有返回精确评测记录编号。',
                    diagnostic: diagnostic(),
                };
            }
            captureStage = 'receipt-confirmed';
            return {
                ok: true,
                status: 200,
                submissionId,
                detailUrl: `${location.origin}/acm/contest/view-submission?submissionId=${encodeURIComponent(submissionId)}`,
            };
        },
        args: [
            {
                contestId: request.problem.contestId,
                problemIndex: request.problem.index,
                languageLabel,
                sourceCode: request.sourceCode,
                deadlineAt:
                    Date.parse(request.createdAt) +
                    UNATTEMPTED_SUBMISSION_WINDOW_MS,
            },
        ],
    });
    return (
        results[0]?.result ?? {
            ok: false,
            status: 0,
            error: '牛客页面没有返回提交结果。',
        }
    );
};

const submitLuoguInMainWorld = async (
    tabId: number,
    request: SubmissionRequest,
    language: number,
    enableO2: number,
): Promise<{
    ok: boolean;
    status: number;
    payload?: unknown;
    error?: string;
}> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (input: {
            problemId: string;
            contestId?: string;
            language: number;
            sourceCode: string;
            enableO2: number;
        }) => {
            const csrf = document
                .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
                ?.getAttribute('content');
            if (!csrf) {
                return {
                    ok: false,
                    status: 0,
                    error: '没有找到洛谷提交令牌。',
                };
            }
            const url = new URL(
                `/fe/api/problem/submit/${encodeURIComponent(input.problemId)}`,
                location.href,
            );
            if (input.contestId)
                url.searchParams.set('contestId', input.contestId);
            try {
                const response = await fetch(url, {
                    method: 'POST',
                    credentials: 'include',
                    cache: 'no-store',
                    headers: {
                        'content-type': 'application/json',
                        'x-csrf-token': csrf,
                        'x-requested-with': 'XMLHttpRequest',
                        'x-lentille-request': 'content-only',
                    },
                    body: JSON.stringify({
                        lang: input.language,
                        code: input.sourceCode,
                        enableO2: input.enableO2,
                    }),
                });
                const raw = await response.text();
                let payload: unknown = null;
                try {
                    payload = JSON.parse(raw);
                } catch {
                    payload = { message: raw.slice(0, 500) };
                }
                const root = payload as {
                    data?: { rid?: unknown };
                    rid?: unknown;
                } | null;
                const rid = root?.data?.rid ?? root?.rid;
                const id =
                    typeof rid === 'number' && Number.isSafeInteger(rid)
                        ? String(rid)
                        : typeof rid === 'string'
                          ? rid.trim()
                          : '';
                return {
                    ok: response.ok,
                    status: response.status,
                    payload,
                };
            } catch (error) {
                return {
                    ok: false,
                    status: 0,
                    error:
                        error instanceof Error
                            ? error.message
                            : '洛谷页面提交请求失败。',
                };
            }
        },
        args: [
            {
                problemId: request.problem.id,
                contestId: request.problem.contestId,
                language,
                sourceCode: request.sourceCode,
                enableO2,
            },
        ],
    });
    return (
        results[0]?.result ?? {
            ok: false,
            status: 0,
            error: '洛谷页面没有返回提交结果。',
        }
    );
};

const stageLuoguOfficialSubmissionInMainWorld = async (
    tabId: number,
    request: SubmissionRequest,
    language?: number,
): Promise<{ ok: boolean; error?: string }> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (input: {
            sourceCode: string;
            language?: number;
            requestedLanguage: SubmissionRequest['language'];
        }) => {
            try {
                const pageWindow = window as typeof window &
                    Record<string, unknown>;
                const chunkKey = Object.keys(pageWindow).find((key) =>
                    key.startsWith('webpackChunk_luogu'),
                );
                const chunks = chunkKey
                    ? (pageWindow[chunkKey] as Array<unknown> | undefined)
                    : undefined;
                if (!chunks?.push)
                    return {
                        ok: false,
                        error: '没有找到洛谷官方提交组件。',
                    };

                let webpackRequire:
                    | (((id: string | number) => Record<string, unknown>) & {
                          c?: Record<
                              string,
                              { exports?: Record<string, unknown> }
                          >;
                          m?: Record<string, (...args: unknown[]) => unknown>;
                      })
                    | undefined;
                chunks.push([
                    [`cph-${Date.now()}`],
                    {},
                    (runtime: typeof webpackRequire) => {
                        webpackRequire = runtime;
                    },
                ]);
                if (!webpackRequire)
                    return {
                        ok: false,
                        error: '无法连接洛谷官方提交组件。',
                    };

                let componentModule = Object.values(webpackRequire.c ?? {})
                    .map((module) => module.exports)
                    .find((exports) => exports?.InjectUserCode);
                if (!componentModule) {
                    const entry = Object.entries(webpackRequire.m ?? {}).find(
                        ([, factory]) =>
                            String(factory).includes('InjectUserCode'),
                    );
                    if (entry) componentModule = webpackRequire(entry[0]);
                }
                const injectKey = componentModule?.InjectUserCode;
                if (!injectKey)
                    return {
                        ok: false,
                        error: '洛谷源码注入点已经变化。',
                    };

                type VueRoot = Element & {
                    __vue_app__?: {
                        _context?: {
                            provides?: Record<PropertyKey, unknown>;
                        };
                    };
                };
                const roots = [
                    document.querySelector('#app'),
                    ...Array.from(document.querySelectorAll('body > *')),
                ] as VueRoot[];
                const app = roots.find(
                    (root) => root?.__vue_app__,
                )?.__vue_app__;
                const userCode = app?._context?.provides?.[
                    injectKey as PropertyKey
                ] as { code?: string; language?: number } | undefined;
                if (!userCode)
                    return {
                        ok: false,
                        error: '没有取得洛谷官方编辑器状态。',
                    };

                let selectedLanguage = input.language;
                if (!selectedLanguage) {
                    const response = await fetch('/_lfe/config', {
                        credentials: 'include',
                        cache: 'no-store',
                        headers: {
                            'x-lentille-request': 'content-only',
                        },
                    });
                    if (!response.ok)
                        return {
                            ok: false,
                            error: `读取洛谷语言列表失败（HTTP ${response.status}）。`,
                        };
                    const config = (await response.json()) as {
                        codeLanguages?: Record<
                            string,
                            {
                                value?: number;
                                id?: number;
                                name?: string;
                                disabled?: boolean;
                            }
                        >;
                    };
                    const options = Object.entries(
                        config.codeLanguages ?? {},
                    ).flatMap(([key, option]) => {
                        const value = Number(option.value ?? option.id ?? key);
                        return Number.isSafeInteger(value) &&
                            !option.disabled &&
                            option.name
                            ? [{ value, label: option.name }]
                            : [];
                    });
                    const score = (label: string): number => {
                        if (input.requestedLanguage === 'cpp') {
                            if (!/c\+\+/i.test(label)) return -1;
                            const version = Number(
                                label.match(/c\+\+\s*(\d+)/i)?.[1] ?? 0,
                            );
                            return version || 1;
                        }
                        if (input.requestedLanguage === 'python') {
                            if (/pypy\s*3/i.test(label)) return 300;
                            if (/python\s*3/i.test(label)) return 200;
                            return -1;
                        }
                        if (!/rust/i.test(label)) return -1;
                        const version = Number(
                            label.match(/(20\d{2})/)?.[1] ?? 0,
                        );
                        return 100 + version;
                    };
                    selectedLanguage = options
                        .map((option) => ({
                            ...option,
                            score: score(option.label),
                        }))
                        .filter((option) => option.score >= 0)
                        .sort(
                            (left, right) => right.score - left.score,
                        )[0]?.value;
                }
                if (!selectedLanguage)
                    return {
                        ok: false,
                        error: '洛谷当前没有可用的匹配语言。',
                    };

                userCode.code = input.sourceCode;
                userCode.language = selectedLanguage;
                if (location.hash !== '#submit') location.hash = '#submit';

                const deadline = Date.now() + 6_000;
                let submitButton: HTMLElement | undefined;
                while (Date.now() < deadline) {
                    const candidates = Array.from(
                        document.querySelectorAll<HTMLElement>(
                            'button, a, [role="button"]',
                        ),
                    ).filter((element) => {
                        const style = getComputedStyle(element);
                        const box = element.getBoundingClientRect();
                        return (
                            style.display !== 'none' &&
                            style.visibility !== 'hidden' &&
                            box.width > 0 &&
                            box.height > 0
                        );
                    });
                    submitButton =
                        candidates.find((element) =>
                            /提交.*(?:评测|测评|判题)/.test(
                                element.textContent?.trim() ?? '',
                            ),
                        ) ??
                        candidates.find(
                            (element) =>
                                /^(?:提交|提交答案)$/.test(
                                    element.textContent?.trim() ?? '',
                                ) &&
                                !String(element.getAttribute('href') ?? '')
                                    .toLowerCase()
                                    .includes('#submit'),
                        );
                    if (submitButton) break;
                    await new Promise((resolve) => setTimeout(resolve, 100));
                }
                if (!submitButton)
                    return {
                        ok: false,
                        error: '没有找到洛谷官方提交按钮。',
                    };
                submitButton.click();
                return { ok: true };
            } catch (error) {
                return {
                    ok: false,
                    error:
                        error instanceof Error
                            ? error.message
                            : '打开洛谷官方验证界面失败。',
                };
            }
        },
        args: [
            {
                sourceCode: request.sourceCode,
                language,
                requestedLanguage: request.language,
            },
        ],
    });
    return (
        results[0]?.result ?? {
            ok: false,
            error: '洛谷页面没有返回官方提交界面的状态。',
        }
    );
};

const submitAtCoderInMainWorld = async (
    tabId: number,
    request: SubmissionRequest,
    language: string,
): Promise<{
    ok: boolean;
    status: number;
    formSubmitted?: boolean;
    needsUserAction?: boolean;
    submissionId?: string;
    error?: string;
}> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: async (input: {
            contestId: string;
            problemId: string;
            language: string;
            sourceCode: string;
            deadlineAt: number;
        }) => {
            const hasPendingCloudflare = () => {
                if (
                    document.querySelector(
                        '#challenge-running, #challenge-stage',
                    )
                )
                    return true;
                const response = document.querySelector<HTMLInputElement>(
                    'input[name="cf-turnstile-response"]',
                );
                if (response?.value.trim()) return false;
                return Boolean(
                    document.querySelector(
                        [
                            'iframe[src*="challenges.cloudflare.com"]',
                            'iframe[src*="challenge-platform"]',
                            '.cf-turnstile',
                            '.cf-challenge',
                            '[data-sitekey][class*="turnstile"]',
                            'input[name="cf-turnstile-response"]',
                        ].join(','),
                    ),
                );
            };
            const waitForCloudflare = async (): Promise<boolean> => {
                while (
                    hasPendingCloudflare() &&
                    Date.now() < input.deadlineAt
                ) {
                    await new Promise((resolve) =>
                        setTimeout(
                            resolve,
                            Math.min(500, input.deadlineAt - Date.now()),
                        ),
                    );
                }
                return hasPendingCloudflare();
            };
            if (await waitForCloudflare()) {
                return {
                    ok: false,
                    status: 0,
                    needsUserAction: true,
                    error: '请在当前浏览器标签页完成 Cloudflare 人机验证。',
                };
            }
            const task = document.querySelector<HTMLSelectElement>(
                'select[name="data.TaskScreenName"], #select-task',
            );
            const form = task?.closest('form') as HTMLFormElement | null;
            if (!task || !form) {
                return {
                    ok: false,
                    status: 0,
                    error: '没有找到 AtCoder 官方提交表单。',
                };
            }
            const setValue = (
                element:
                    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
                value: string,
            ) => {
                element.value = value;
                element.dispatchEvent(new Event('input', { bubbles: true }));
                element.dispatchEvent(new Event('change', { bubbles: true }));
            };
            setValue(task, input.problemId);
            // AtCoder switches the visible language selector when the task
            // changes. Let that synchronous page handler finish, then resolve
            // the exact selector belonging to this task.
            await Promise.resolve();
            const escaped = input.problemId.replace(
                /[^A-Za-z0-9_-]/g,
                (value) => `\\${value}`,
            );
            const languageSelect =
                form.querySelector<HTMLSelectElement>(
                    `#select-lang-${escaped} select[name="data.LanguageId"]`,
                ) ??
                form.querySelector<HTMLSelectElement>(
                    'select[name="data.LanguageId"]',
                );
            // Only accept an actual form textarea. A generic #sourceCode
            // selector can match an editor wrapper, which made an assignment
            // appear successful while the submitted form remained empty.
            const source = form.querySelector<HTMLTextAreaElement>(
                'textarea[name="sourceCode"], textarea[name="data.SourceCode"]',
            );
            if (!languageSelect || !source) {
                return {
                    ok: false,
                    status: 0,
                    error: '没有找到 AtCoder 的语言或源码输入框，页面结构可能已经变化。',
                };
            }
            setValue(languageSelect, input.language);
            const canonical = (value: string) => value.replace(/\r\n?/g, '\n');
            type EditorBridge = {
                kind: string;
                setValue(value: string): void;
                getValue(): string;
            };
            type CodeMirrorInstance = {
                setValue(value: string): void;
                getValue(): string;
            };
            type CodeMirrorHost = Element & {
                CodeMirror?: CodeMirrorInstance;
            };
            const editorCandidates = [
                source.nextElementSibling,
                source.previousElementSibling,
                source.parentElement?.querySelector('.CodeMirror'),
                form.querySelector('.CodeMirror'),
            ].filter((element): element is Element => Boolean(element));
            const codeMirror = editorCandidates
                .map((element) => (element as CodeMirrorHost).CodeMirror)
                .find(
                    (editor): editor is CodeMirrorInstance =>
                        typeof editor?.setValue === 'function' &&
                        typeof editor?.getValue === 'function',
                );
            let editorBridge: EditorBridge | undefined = codeMirror
                ? {
                      kind: 'CodeMirror 5',
                      setValue: (value) => codeMirror.setValue(value),
                      getValue: () => codeMirror.getValue(),
                  }
                : undefined;

            const codeMirror6Host = form.querySelector('.cm-editor') as
                (Element & Record<string, unknown>) | null;
            if (!editorBridge && codeMirror6Host) {
                const host = codeMirror6Host as Record<string, any>;
                const views = [
                    host.editorView,
                    host.view,
                    host.cmView?.view,
                    host.cmView,
                ];
                const view = views.find(
                    (candidate) =>
                        typeof candidate?.dispatch === 'function' &&
                        typeof candidate?.state?.doc?.toString === 'function',
                );
                if (view) {
                    editorBridge = {
                        kind: 'CodeMirror 6',
                        setValue: (value) =>
                            view.dispatch({
                                changes: {
                                    from: 0,
                                    to: view.state.doc.length,
                                    insert: value,
                                },
                            }),
                        getValue: () => view.state.doc.toString(),
                    };
                }
            }

            const pageWindow = window as typeof window & {
                monaco?: {
                    editor?: {
                        getModels?(): Array<{
                            setValue(value: string): void;
                            getValue(): string;
                        }>;
                    };
                };
                ace?: {
                    edit?(element: Element): {
                        setValue(value: string, cursor?: number): void;
                        getValue(): string;
                    };
                };
            };
            const monacoHost = form.querySelector('.monaco-editor');
            const monacoModels = monacoHost
                ? (pageWindow.monaco?.editor?.getModels?.() ?? [])
                : [];
            if (!editorBridge && monacoHost && monacoModels.length === 1) {
                const model = monacoModels[0];
                editorBridge = {
                    kind: 'Monaco',
                    setValue: (value) => model.setValue(value),
                    getValue: () => model.getValue(),
                };
            }

            const aceHost = form.querySelector('.ace_editor') as
                | (Element & {
                      env?: {
                          editor?: {
                              setValue(value: string, cursor?: number): void;
                              getValue(): string;
                          };
                      };
                  })
                | null;
            if (!editorBridge && aceHost) {
                const editor =
                    aceHost.env?.editor ?? pageWindow.ace?.edit?.(aceHost);
                if (editor) {
                    editorBridge = {
                        kind: 'Ace',
                        setValue: (value) => editor.setValue(value, -1),
                        getValue: () => editor.getValue(),
                    };
                }
            }

            const enhancedEditor = form.querySelector(
                '.CodeMirror, .cm-editor, .monaco-editor, .ace_editor',
            );
            if (enhancedEditor && !editorBridge) {
                return {
                    ok: false,
                    status: 0,
                    error: `检测到尚未支持的 AtCoder 可视编辑器（${enhancedEditor.className || enhancedEditor.tagName}），已停止提交。`,
                };
            }
            // Update the visible editor first so its submit hook cannot
            // overwrite the verified textarea with an empty value.
            editorBridge?.setValue(input.sourceCode);
            setValue(source, input.sourceCode);
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (
                task.value !== input.problemId ||
                languageSelect.value !== input.language ||
                canonical(source.value) !== canonical(input.sourceCode) ||
                (editorBridge &&
                    canonical(editorBridge.getValue()) !==
                        canonical(input.sourceCode))
            ) {
                return {
                    ok: false,
                    status: 0,
                    error: `AtCoder 表单或可视编辑器${editorBridge ? `（${editorBridge.kind}）` : ''}写入校验失败，已停止提交。`,
                };
            }
            try {
                const action = new URL(
                    form.getAttribute('action') || location.href,
                    location.href,
                );
                if (
                    action.origin !== location.origin ||
                    action.pathname !== `/contests/${input.contestId}/submit`
                ) {
                    return {
                        ok: false,
                        status: 0,
                        error: 'AtCoder 提交表单地址不符合预期，已停止提交。',
                    };
                }
                const serialized = new FormData(form);
                if (
                    serialized.get('data.TaskScreenName') !== input.problemId ||
                    serialized.get('data.LanguageId') !== input.language ||
                    canonical(String(serialized.get('sourceCode') ?? '')) !==
                        canonical(input.sourceCode) ||
                    !serialized.get('csrf_token')
                ) {
                    return {
                        ok: false,
                        status: 0,
                        error: 'AtCoder 表单序列化校验失败，已停止提交。',
                    };
                }
                const submit = form.querySelector<
                    HTMLButtonElement | HTMLInputElement
                >('#submit, button[type="submit"], input[type="submit"]');
                if (!submit || submit.disabled) {
                    return {
                        ok: false,
                        status: 0,
                        error: 'AtCoder 官方提交按钮不存在或不可用。',
                    };
                }
                // Follow the same path as a user pressing AtCoder's official
                // button. This runs page/editor click hooks before the native
                // form navigation, while the attempt gate guarantees one click.
                if (await waitForCloudflare()) {
                    return {
                        ok: false,
                        status: 0,
                        needsUserAction: true,
                        error: '请在当前浏览器标签页完成 Cloudflare 人机验证。',
                    };
                }
                if (Date.now() >= input.deadlineAt) {
                    return {
                        ok: false,
                        status: 0,
                        error: '提交准备已超时，请在 VS Code 中重新提交。',
                    };
                }
                submit.click();
                return { ok: true, status: 0, formSubmitted: true };
            } catch (error) {
                return {
                    ok: false,
                    status: 0,
                    error:
                        error instanceof Error
                            ? error.message
                            : 'AtCoder 页面提交请求失败。',
                };
            }
        },
        args: [
            {
                contestId: request.problem.contestId ?? '',
                problemId: request.problem.id,
                language,
                sourceCode: request.sourceCode,
                deadlineAt:
                    Date.parse(request.createdAt) +
                    UNATTEMPTED_SUBMISSION_WINDOW_MS,
            },
        ],
    });
    return (
        results[0]?.result ?? {
            ok: false,
            status: 0,
            error: 'AtCoder 页面没有返回提交结果。',
        }
    );
};

chrome.action.onClicked.addListener(() => {
    void (async () => {
        if (parseInProgress) {
            await setParseBadge('…', '#2563eb', 'exCPH 正在解析当前题目');
            return;
        }
        parseInProgress = true;
        try {
            await setParseBadge('…', '#2563eb', 'exCPH 正在解析当前题目');
            await updateParseDiagnostic('started');
            await connect();
            const connected =
                socket?.readyState === WebSocket.OPEN ||
                await waitForConnection(1500);
            if (!connected) {
                await setParseBadge(
                    '!', '#b91c1c',
                    '尚未连接 exCPH，请更新浏览器后端并重载所有 VS Code 窗口。',
                );
                return;
            }
            const result = await addCurrentTaskToVscode();
            const parsedPage = parseDiagnostic?.page;
            await updateParseDiagnostic(
                result.ok ? 'completed' : 'failed',
                result.ok
                    ? { page: parsedPage, message: result.taskName }
                    : {
                          page: parsedPage,
                          message: result.error?.slice(0, 1200),
                      },
            );
            await setParseBadge(
                result.ok ? '✓' : '!',
                result.ok ? '#15803d' : '#b91c1c',
                result.ok
                    ? `已添加题目：${result.taskName}`
                    : (result.error ?? '当前题目添加失败'),
            );
        } catch (error) {
            const message =
                error instanceof Error ? error.message : '当前题目添加失败。';
            await updateParseDiagnostic('failed', {
                page: parseDiagnostic?.page,
                message: message.slice(0, 500),
            }).catch(() => undefined);
            await setParseBadge('!', '#b91c1c', message).catch(() => undefined);
        } finally {
            parseInProgress = false;
        }
    })();
});

const handleServerMessage = async (message: ServerMessage): Promise<void> => {
    if (message.protocolVersion !== PROTOCOL_VERSION) return;
    if (message.type === 'commit_check_result') {
        const pending = pendingCommitChecks.get(message.nonce);
        if (
            pending &&
            pending.jobId === message.jobId &&
            pending.owner === socket
        ) {
            clearTimeout(pending.timer);
            pendingCommitChecks.delete(message.nonce);
            pending.resolve(message.ok);
        }
        return;
    }
    if (message.type === 'ping') {
        send({
            type: 'pong',
            protocolVersion: PROTOCOL_VERSION,
            sentAt: message.sentAt,
        });
        return;
    }
    if (message.type === 'cancel') {
        await cancelJob(message.jobId);
        return;
    }
    if (message.type === 'parse_request') {
        const result = await parseActiveTab();
        send({
            type: 'parse_result',
            protocolVersion: PROTOCOL_VERSION,
            requestId: message.requestId,
            ...result,
        });
        return;
    }
    if (message.type === 'codeforces_contest_request') {
        const result = await parseCodeforcesContest(message.contest);
        send({
            type: 'codeforces_contest_result',
            protocolVersion: PROTOCOL_VERSION,
            requestId: message.requestId,
            ...result,
        });
        return;
    }
    if (message.type === 'contest_request') {
        const result = await parseContest(message.contest);
        send({
            type: 'contest_result',
            protocolVersion: PROTOCOL_VERSION,
            requestId: message.requestId,
            ...result,
        });
        return;
    }
    if (message.type === 'stop_tracking') {
        await stopTracking(message.jobId);
        return;
    }
    if (message.type === 'event_ack') {
        await acknowledgeEvent(message.jobId, message.sequence);
        return;
    }
    if (message.type === 'submit_request') {
        // Duplicate delivery can arrive in the same event loop turn. Serialize
        // the complete record-and-open operation so one job cannot open two
        // browser tabs.
        const start = startJobQueue.then(() => startJob(message.request));
        startJobQueue = start.catch(() => undefined);
        await start;
    }
};

const startJob = async (request: SubmissionRequest): Promise<void> => {
    if (revokedJobIds.has(request.jobId)) return;
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    if (request.oj === 'luogu') {
        jobs[request.jobId] ??= { request, events: [] };
        await storageSet(ACTIVE_JOBS_KEY, jobs);
        send({
            type: 'ack',
            protocolVersion: PROTOCOL_VERSION,
            jobId: request.jobId,
        });
        if (!jobs[request.jobId].terminal) {
            await emit(request.jobId, 'failed', {
                error: {
                    code: 'submission_disabled',
                    message:
                        '洛谷直接提交功能当前已禁用；题目抓取和本地评测仍可使用。',
                    retryable: false,
                },
            });
        }
        return;
    }
    if (jobs[request.jobId]) {
        send({
            type: 'ack',
            protocolVersion: PROTOCOL_VERSION,
            jobId: request.jobId,
        });
        if (
            !jobs[request.jobId].terminal &&
            !jobs[request.jobId].attemptedAt &&
            !isFreshSubmissionRequest(jobs[request.jobId].request.createdAt)
        ) {
            await emit(request.jobId, 'needs_user_action', {
                error: {
                    code: 'submission_window_expired',
                    message: '原提交命令已超时，本任务不会自动提交。',
                    retryable: true,
                },
            });
            return;
        }
        if (
            !jobs[request.jobId].tabId &&
            !jobs[request.jobId].terminal &&
            !isBlockedBeforeAttempt(jobs[request.jobId])
        ) {
            const tab = await openSubmissionTab(request);
            jobs[request.jobId].tabId = tab.id;
            await storageSet(ACTIVE_JOBS_KEY, jobs);
        }
        return;
    }
    jobs[request.jobId] = { request, events: [] };
    await storageSet(ACTIVE_JOBS_KEY, jobs);
    send({
        type: 'ack',
        protocolVersion: PROTOCOL_VERSION,
        jobId: request.jobId,
    });
    await emit(request.jobId, 'dispatched');
    if (!isFreshSubmissionRequest(request.createdAt)) {
        await emit(request.jobId, 'needs_user_action', {
            error: {
                code: 'submission_window_expired',
                message: '原提交命令已超时，本任务不会自动提交。',
                retryable: true,
            },
        });
        return;
    }
    try {
        const tab = await openSubmissionTab(request);
        // emit(dispatched) reloads and writes the job record. Do not write the
        // stale pre-emit object here or its empty events array erases that
        // event, breaking resume after VS Code/Chrome reloads.
        const currentJobs = await storageGet<Record<string, ActiveJob>>(
            ACTIVE_JOBS_KEY,
            {},
        );
        const currentJob = currentJobs[request.jobId];
        if (!currentJob) {
            if (tab.id) await chrome.tabs.remove(tab.id).catch(() => undefined);
            return;
        }
        currentJob.tabId = tab.id;
        await storageSet(ACTIVE_JOBS_KEY, currentJobs);
        await sendDiagnostic();
        if (tab.id && navigationFailedTabs.has(tab.id)) {
            await emit(request.jobId, 'needs_user_action', {
                error: {
                    code: 'submission_page_navigation_failed',
                    message:
                        '提交页面加载失败。本任务不会在网络恢复后自动提交；请检查页面后在 VS Code 中重新提交。',
                    retryable: true,
                },
            });
            return;
        }
        // document_idle may run before the tab id is persisted on a very fast
        // page. If the tab has already completed, explicitly dispatch once.
        if (tab.id && tab.status === 'complete') {
            await dispatchJobToTab(tab.id);
        }
    } catch (error) {
        await emit(request.jobId, 'failed', {
            error: {
                code: 'submission_tab_failed',
                message: error instanceof Error ? error.message : String(error),
                retryable: true,
            },
        });
    }
};

const openSubmissionTab = (
    request: SubmissionRequest,
): Promise<{ id?: number; status?: string }> =>
    createSubmissionTab(
        {
            getNormalWindows: () =>
                chrome.windows.getAll({ windowTypes: ['normal'] }),
            createWindow: (options) => chrome.windows.create(options),
            createTab: (options) => chrome.tabs.create(options),
            queryTabs: (options) => chrome.tabs.query(options),
        },
        getAdapter(request.oj).resolveSubmitUrl(request),
        AUTOMATIC_SUBMISSION_TAB_ACTIVE,
    );

const throttleQojPolling = async (tabId: number): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const job = Object.values(jobs).find(
        (candidate) =>
            candidate.tabId === tabId &&
            candidate.request.oj === 'qoj' &&
            !candidate.terminal,
    );
    if (!job) return;
    try {
        const results = await chrome.scripting.executeScript({
            target: { tabId, allFrames: false },
            world: 'MAIN',
            func: installQojNativePollingThrottle,
            args: [2_000],
        });
        if (results.some((result) => result.result === true)) {
            await appendJobDiagnostic(
                job.request.jobId,
                'qoj_polling_throttled',
                'nativeIntervalMs=2000',
            );
        }
    } catch (error) {
        await appendJobDiagnostic(
            job.request.jobId,
            'qoj_polling_throttle_failed',
            error instanceof Error ? error.message : String(error),
        );
    }
};

const dispatchJobToTab = async (tabId: number): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const job = Object.values(jobs).find(
        (candidate) => candidate.tabId === tabId && !candidate.terminal,
    );
    if (!job) return;
    if (revokedJobIds.has(job.request.jobId)) return;
    if (isBlockedBeforeAttempt(job)) return;
    if (!job.attemptedAt && navigationFailedTabs.has(tabId)) return;
    if (job.request.oj === 'qoj') await throttleQojPolling(tabId);
    const confirmed = submittedEvent(job);
    try {
        await chrome.tabs.sendMessage(tabId, {
            type: 'cph-submit-job',
            request: job.request,
            attemptedAt: job.attemptedAt,
            receipt:
                confirmed?.submissionId && confirmed.detailUrl
                    ? {
                          jobId: job.request.jobId,
                          submissionId: confirmed.submissionId,
                          detailUrl: confirmed.detailUrl,
                      }
                    : undefined,
        });
    } catch {
        try {
            await chrome.scripting.executeScript({
                target: { tabId, allFrames: false },
                files: ['dist/multiOjContentScript.js'],
            });
        } catch (error) {
            await emit(job.request.jobId, 'needs_user_action', {
                error: {
                    code: 'submission_page_unavailable',
                    message:
                        '无法在提交页启动 exCPH，请重新加载浏览器后端、允许访问此网站，再刷新页面。',
                    retryable: true,
                },
            });
        }
    }
};

const cancelJob = async (jobId: string): Promise<void> => {
    revokedJobIds.add(jobId);
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const job = jobs[jobId];
    if (job?.tabId) await chrome.tabs.remove(job.tabId).catch(() => undefined);
    delete jobs[jobId];
    attemptedJobs.delete(jobId);
    blockedBeforeAttemptJobs.delete(jobId);
    await storageSet(ACTIVE_JOBS_KEY, jobs);
};

const stopTracking = async (jobId: string): Promise<void> => {
    revokedJobIds.add(jobId);
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const job = jobs[jobId];
    if (job?.tabId) await chrome.tabs.remove(job.tabId).catch(() => undefined);
    if (job) job.request.sourceCode = '';
    delete jobs[jobId];
    attemptedJobs.delete(jobId);
    blockedBeforeAttemptJobs.delete(jobId);
    await storageSet(ACTIVE_JOBS_KEY, jobs);
};

const resumeSubmittedJobTabs = async (): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    for (const job of Object.values(jobs)) {
        if (job.terminal) continue;
        const receipt = submittedEvent(job);
        if (!receipt?.detailUrl || !job.attemptedAt) continue;
        let tab = job.tabId
            ? await chrome.tabs.get(job.tabId).catch(() => undefined)
            : undefined;
        let exactPage = false;
        try {
            exactPage =
                Boolean(tab?.url) &&
                new URL(tab!.url!).pathname ===
                    new URL(receipt.detailUrl).pathname;
        } catch {
            exactPage = false;
        }
        if (!tab) {
            tab = await chrome.tabs
                .create({ active: false, url: receipt.detailUrl })
                .catch(() => undefined);
        } else if (!exactPage) {
            tab = await chrome.tabs
                .update(tab.id!, {
                    active: false,
                    url: receipt.detailUrl,
                })
                .catch(() => undefined);
        }
        if (!tab?.id) continue;
        job.tabId = tab.id;
        await storageSet(ACTIVE_JOBS_KEY, jobs);
        if (tab.status === 'complete') await dispatchJobToTab(tab.id);
    }
};

const bootstrap = async (): Promise<void> => {
    await discardUnsubmittedJobsWithoutOwner();
    await chrome.storage.local.remove('multiOjPairingToken');
    await connect();
    await resumeSubmittedJobTabs();
};

const acknowledgeEvent = async (
    jobId: string,
    sequence: number,
): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const job = jobs[jobId];
    if (!job?.terminal) return;
    const finalSequence = job.events[job.events.length - 1]?.sequence ?? 0;
    if (sequence < finalSequence) return;
    job.request.sourceCode = '';
    delete jobs[jobId];
    attemptedJobs.delete(jobId);
    blockedBeforeAttemptJobs.delete(jobId);
    await storageSet(ACTIVE_JOBS_KEY, jobs);
};

let emitQueue: Promise<void> = Promise.resolve();

const reserveResultRefresh = (
    jobId: string,
    plan: SubmissionRefreshPlan,
): Promise<boolean> => {
    const next = emitQueue.then(async () => {
        const jobs = await storageGet<Record<string, ActiveJob>>(
            ACTIVE_JOBS_KEY,
            {},
        );
        const attempts = await storageGet<
            Record<string, SubmissionRefreshAttempt>
        >(RESULT_REFRESH_KEY, {});
        const job = jobs[jobId];
        const current = stalledSubmissionRefreshPlan(
            job ? { ...job, resultRefresh: attempts[jobId] } : undefined,
            Date.now(),
        );
        if (
            !current ||
            current.tabId !== plan.tabId ||
            current.sequence !== plan.sequence ||
            current.receipt.submissionId !== plan.receipt.submissionId ||
            current.receipt.detailUrl !== plan.receipt.detailUrl ||
            current.attempt.count !== plan.attempt.count
        )
            return false;
        for (const id of Object.keys(attempts)) {
            if (!jobs[id] || jobs[id].terminal) delete attempts[id];
        }
        attempts[jobId] = current.attempt;
        await storageSet(RESULT_REFRESH_KEY, attempts);
        return true;
    });
    emitQueue = next.then(
        () => undefined,
        () => undefined,
    );
    return next;
};

let refreshingResultTabs = false;
const refreshStalledResultTabs = async (): Promise<void> => {
    if (refreshingResultTabs) return;
    refreshingResultTabs = true;
    try {
        const jobs = await storageGet<Record<string, ActiveJob>>(
            ACTIVE_JOBS_KEY,
            {},
        );
        for (const jobId of Object.keys(jobs)) {
            await refreshStalledSubmission(jobId, {
                now: Date.now,
                getJob: async (id) => {
                    const job = (
                        await storageGet<Record<string, ActiveJob>>(
                            ACTIVE_JOBS_KEY,
                            {},
                        )
                    )[id];
                    if (!job) return undefined;
                    const attempts = await storageGet<
                        Record<string, SubmissionRefreshAttempt>
                    >(RESULT_REFRESH_KEY, {});
                    return { ...job, resultRefresh: attempts[id] };
                },
                getTab: (tabId) => chrome.tabs.get(tabId),
                reserve: reserveResultRefresh,
                reload: (tabId, options) => chrome.tabs.reload(tabId, options),
                navigate: (tabId, options) =>
                    chrome.tabs.update(tabId, options),
                diagnostic: appendJobDiagnostic,
            });
        }
    } catch (error) {
        log(
            `Result refresh watchdog failed: ${error instanceof Error ? error.message : String(error)}`,
        );
    } finally {
        refreshingResultTabs = false;
    }
};

const emit = (
    jobId: string,
    state: SubmissionEvent['state'],
    detail: Partial<SubmissionEvent> = {},
): Promise<void> => {
    // Reject a fresh dispatch before the queued storage write completes.
    if (state === 'needs_user_action') blockedBeforeAttemptJobs.add(jobId);
    const next = emitQueue.then(() => emitNow(jobId, state, detail));
    emitQueue = next.catch(() => undefined);
    return next;
};

const emitNow = async (
    jobId: string,
    state: SubmissionEvent['state'],
    detail: Partial<SubmissionEvent>,
): Promise<void> => {
    const jobs = await storageGet<Record<string, ActiveJob>>(
        ACTIVE_JOBS_KEY,
        {},
    );
    const job = jobs[jobId];
    if (!job) return;
    const previous = job.events[job.events.length - 1];
    const eventDetail = preserveSubmissionProgress(previous, detail);
    if (
        state === 'needs_user_action' &&
        !job.attemptedAt &&
        eventDetail.error &&
        !eventDetail.error.message.includes('不会自动')
    ) {
        eventDetail.error = {
            ...eventDetail.error,
            message: `${eventDetail.error.message} 本任务不会自动提交；处理后请在 VS Code 中重新提交。`,
        };
    }
    if (shouldSkipSubmissionEvent(previous, state, eventDetail)) return;

    const sequences = await storageGet<Record<string, number>>(
        SEQUENCES_KEY,
        {},
    );
    const event: SubmissionEvent = {
        protocolVersion: PROTOCOL_VERSION,
        jobId,
        sequence: (sequences[jobId] ?? 0) + 1,
        state,
        timestamp: new Date().toISOString(),
        ...eventDetail,
    };
    sequences[jobId] = event.sequence;
    await storageSet(SEQUENCES_KEY, sequences);
    job.events ??= [];
    job.events.push(event);
    job.terminal = isTerminalState(state);
    await storageSet(ACTIVE_JOBS_KEY, jobs);
    if (job.terminal) {
        await storageSet(LAST_TERMINAL_DIAGNOSTIC_KEY, jobDiagnostic(job));
    }
    send({ type: 'event', protocolVersion: PROTOCOL_VERSION, event });
    await sendDiagnostic();
    if (isTerminalState(state)) {
        // Keep the result page open. Besides matching normal browser
        // expectations, this lets users inspect the exact OJ result after the
        // backend has finished tracking it.
        job.request.sourceCode = '';
        await storageSet(ACTIVE_JOBS_KEY, jobs);
        try {
            await chrome.notifications.create({
                type: 'basic',
                iconUrl: chrome.runtime.getURL('icon-48.png'),
                title: `exCPH 提交结果：${submissionStatusCode({
                    ...event,
                    oj: job.request.oj,
                })}`,
                message: event.verdict ?? event.error?.message ?? jobId,
            });
        } catch {
            // Notification delivery is independent from submission tracking.
        }
    }
};

const armPtaSubmissionCaptureInMainWorld = async (
    tabId: number,
): Promise<{ ok: boolean }> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => {
            type CaptureState = {
                submissionId?: string;
                examId?: string;
                apiBase?: string;
                restore(): void;
            };
            const page = window as typeof window & {
                __cphPtaSubmissionCapture?: CaptureState;
            };
            page.__cphPtaSubmissionCapture?.restore();
            const originalFetch = window.fetch;
            const originalOpen = XMLHttpRequest.prototype.open;
            const originalSend = XMLHttpRequest.prototype.send;
            let restored = false;
            const state: CaptureState = {
                restore: () => {
                    if (restored) return;
                    restored = true;
                    window.fetch = originalFetch;
                    XMLHttpRequest.prototype.open = originalOpen;
                    XMLHttpRequest.prototype.send = originalSend;
                },
            };
            const isSubmitUrl = (value: string): boolean =>
                /\/api\/exams\/[^/]+\/(?:exam-)?submissions(?:[?#]|$)/.test(
                    value,
                );
            const acceptPayload = (payload: unknown): void => {
                const root = payload as Record<string, unknown> | undefined;
                const data = root?.data as Record<string, unknown> | undefined;
                const submission = (root?.submission ?? data?.submission) as
                    Record<string, unknown> | undefined;
                const value =
                    root?.submissionId ?? data?.submissionId ?? submission?.id;
                if (
                    (typeof value === 'string' || typeof value === 'number') &&
                    /^[A-Za-z0-9_-]+$/.test(String(value))
                ) {
                    state.submissionId = String(value);
                }
            };
            window.fetch = async (...args) => {
                const response = await originalFetch(...args);
                const request = args[0];
                const url =
                    typeof request === 'string'
                        ? request
                        : request instanceof URL
                          ? request.href
                          : request.url;
                const method = (
                    args[1]?.method ??
                    (request instanceof Request ? request.method : 'GET')
                ).toUpperCase();
                if (method === 'POST' && isSubmitUrl(url)) {
                    const absolute = new URL(url, location.href).href;
                    const api = absolute.match(/^(.*)\/api\/exams\/([^/]+)/);
                    state.apiBase = api?.[1];
                    state.examId = api?.[2];
                    void response
                        .clone()
                        .json()
                        .then(acceptPayload)
                        .catch(() => undefined);
                }
                return response;
            };
            XMLHttpRequest.prototype.open = function (
                method: string,
                url: string | URL,
                ...rest: unknown[]
            ) {
                const request = this as XMLHttpRequest & {
                    __cphPtaSubmitRequest?: boolean;
                };
                const value = String(url);
                request.__cphPtaSubmitRequest =
                    method.toUpperCase() === 'POST' && isSubmitUrl(value);
                if (request.__cphPtaSubmitRequest) {
                    const absolute = new URL(value, location.href).href;
                    const api = absolute.match(/^(.*)\/api\/exams\/([^/]+)/);
                    state.apiBase = api?.[1];
                    state.examId = api?.[2];
                }
                return originalOpen.call(
                    this,
                    method,
                    url,
                    rest.length > 0 ? (rest[0] as boolean) : true,
                    rest[1] as string | undefined,
                    rest[2] as string | undefined,
                );
            };
            XMLHttpRequest.prototype.send = function (
                body?: Document | XMLHttpRequestBodyInit | null,
            ) {
                const request = this as XMLHttpRequest & {
                    __cphPtaSubmitRequest?: boolean;
                };
                if (request.__cphPtaSubmitRequest) {
                    this.addEventListener(
                        'load',
                        () => {
                            try {
                                acceptPayload(JSON.parse(this.responseText));
                            } catch {
                                // A non-JSON response cannot contain the
                                // structured PTA submission receipt.
                            }
                        },
                        { once: true },
                    );
                }
                return originalSend.call(this, body);
            };
            page.__cphPtaSubmissionCapture = state;
            window.setTimeout(() => state.restore(), 120_000);
            return { ok: true };
        },
    });
    return results[0]?.result ?? { ok: false };
};

const readPtaSubmissionCaptureInMainWorld = async (
    tabId: number,
): Promise<{ submissionId?: string; examId?: string; apiBase?: string }> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => {
            const page = window as typeof window & {
                __cphPtaSubmissionCapture?: {
                    submissionId?: string;
                    examId?: string;
                    apiBase?: string;
                    restore(): void;
                };
            };
            const state = page.__cphPtaSubmissionCapture;
            if (!state?.submissionId) return {};
            const submissionId = state.submissionId;
            const examId = state.examId;
            const apiBase = state.apiBase;
            state.restore();
            delete page.__cphPtaSubmissionCapture;
            return { submissionId, examId, apiBase };
        },
    });
    return results[0]?.result ?? {};
};

const readPtaSubmissionResultInMainWorld = async (
    tabId: number,
    submissionId: string,
    persistedExamId?: string,
    persistedApiBase?: string,
): Promise<{ ok: boolean; payload?: unknown; status?: number }> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [submissionId, persistedExamId, persistedApiBase],
        func: readFreshPtaSubmissionResult,
    });
    return results[0]?.result ?? { ok: false };
};

const controlOjPageInMainWorld = async (
    tabId: number,
    action: 'clear' | 'read' | 'write-editor',
    sourceCode = '',
): Promise<Record<string, unknown>> => {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [action, sourceCode],
        func: (requestedAction: string, source: string) => {
            type Capture = {
                receipt?: { submissionId: string };
                results: Record<string, Record<string, unknown>>;
            };
            const page = window as typeof window & {
                __cphOjResultCapture?: Capture;
                monaco?: {
                    editor?: {
                        getModels?(): Array<{
                            getValue(): string;
                            setValue(value: string): void;
                        }>;
                    };
                };
                ace?: {
                    edit?(element: Element): {
                        getValue(): string;
                        setValue(value: string, cursor?: number): void;
                    };
                };
            };
            if (requestedAction === 'clear') {
                if (page.__cphOjResultCapture) {
                    delete page.__cphOjResultCapture.receipt;
                }
                return { ok: true };
            }
            if (requestedAction === 'read') {
                const state = page.__cphOjResultCapture;
                return state
                    ? {
                          ok: true,
                          receipt: state.receipt,
                          results: state.results,
                      }
                    : { ok: false };
            }

            const canonical = (value: string): string =>
                value.replace(/\r\n?/g, '\n');
            const codeMirrorHost = document.querySelector(
                '#submitModal .CodeMirror, .CodeMirror',
            ) as
                | (Element & {
                      CodeMirror?: {
                          getValue(): string;
                          setValue(value: string): void;
                          save?(): void;
                      };
                  })
                | null;
            if (codeMirrorHost?.CodeMirror) {
                codeMirrorHost.CodeMirror.setValue(source);
                codeMirrorHost.CodeMirror.save?.();
                return {
                    ok:
                        canonical(codeMirrorHost.CodeMirror.getValue()) ===
                        canonical(source),
                    editor: 'CodeMirror',
                };
            }
            const models = page.monaco?.editor?.getModels?.() ?? [];
            if (models.length === 1) {
                models[0].setValue(source);
                return {
                    ok: canonical(models[0].getValue()) === canonical(source),
                    editor: 'Monaco',
                };
            }
            const aceHost = document.querySelector('.ace_editor');
            const ace = aceHost ? page.ace?.edit?.(aceHost) : undefined;
            if (ace) {
                ace.setValue(source, -1);
                return {
                    ok: canonical(ace.getValue()) === canonical(source),
                    editor: 'Ace',
                };
            }
            const textarea = document.querySelector<HTMLTextAreaElement>(
                '#submitModal textarea[name="source"], #submit-solution, .monaco-editor textarea, textarea[name="source"]',
            );
            if (!textarea) return { ok: false, error: 'editor_not_found' };
            textarea.focus();
            textarea.setSelectionRange(0, textarea.value.length);
            const inserted = document.execCommand('insertText', false, source);
            if (!inserted) {
                const setter = Object.getOwnPropertyDescriptor(
                    HTMLTextAreaElement.prototype,
                    'value',
                )?.set;
                setter?.call(textarea, source);
                textarea.dispatchEvent(
                    new InputEvent('input', {
                        bubbles: true,
                        inputType: 'insertText',
                        data: source,
                    }),
                );
                textarea.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return { ok: true, editor: 'textarea-input' };
        },
    });
    return (results[0]?.result as Record<string, unknown>) ?? { ok: false };
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (
        (message.type === 'cph-oj-capture-clear' ||
            message.type === 'cph-oj-capture-read' ||
            message.type === 'cph-oj-write-editor') &&
        sender.tab?.id
    ) {
        const tabId = sender.tab.id;
        void (async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[String(message.jobId ?? '')];
            if (
                !job ||
                !['libreoj', 'virtualjudge'].includes(job.request.oj) ||
                job.tabId !== tabId
            ) {
                sendResponse({ ok: false });
                return;
            }
            const action =
                message.type === 'cph-oj-capture-clear'
                    ? 'clear'
                    : message.type === 'cph-oj-capture-read'
                      ? 'read'
                      : 'write-editor';
            sendResponse(
                await controlOjPageInMainWorld(
                    tabId,
                    action,
                    action === 'write-editor' ? job.request.sourceCode : '',
                ),
            );
        })();
        return true;
    }
    if (
        (message.type === 'cph-pta-arm-submission-capture' ||
            message.type === 'cph-pta-read-submission-capture' ||
            message.type === 'cph-pta-read-submission-result') &&
        sender.tab?.id
    ) {
        const tabId = sender.tab.id;
        void (async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[String(message.jobId ?? '')];
            const requestedSubmissionId = String(message.submissionId ?? '');
            const recordedSubmissionId = job?.events
                ?.slice()
                .reverse()
                .map((event) => event.submissionId)
                .find(Boolean);
            if (
                !job ||
                job.request.oj !== 'pta' ||
                job.tabId !== tabId ||
                (message.type === 'cph-pta-read-submission-result' &&
                    (!requestedSubmissionId ||
                        requestedSubmissionId !== recordedSubmissionId))
            ) {
                sendResponse({ ok: false });
                return;
            }
            if (message.type === 'cph-pta-arm-submission-capture') {
                sendResponse(await armPtaSubmissionCaptureInMainWorld(tabId));
            } else if (message.type === 'cph-pta-read-submission-capture') {
                const result = await readPtaSubmissionCaptureInMainWorld(tabId);
                if (result.examId) {
                    job.ptaExamId = result.examId;
                    job.ptaApiBase = result.apiBase;
                    await storageSet(ACTIVE_JOBS_KEY, jobs);
                }
                sendResponse(result);
            } else {
                const result = await readPtaSubmissionResultInMainWorld(
                    tabId,
                    requestedSubmissionId,
                    job.ptaExamId,
                    job.ptaApiBase,
                );
                await setTrackingDiagnostic(
                    job.request.jobId,
                    String(
                        (result as { diagnostic?: string }).diagnostic ??
                            'pta_api:no_diagnostic',
                    ),
                );
                sendResponse(result);
            }
        })();
        return true;
    }
    if (message.type === 'cph-atcoder-submit-main-world' && sender.tab?.id) {
        const tabId = sender.tab.id;
        void (async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[String(message.jobId ?? '')];
            const language = String(message.language ?? '');
            if (
                !job ||
                !(await isAuthorizedSubmissionAttempt(job, tabId)) ||
                job.request.oj !== 'atcoder' ||
                !/^\d+$/.test(language)
            ) {
                sendResponse({
                    ok: false,
                    status: 0,
                    error: 'AtCoder 提交任务校验失败。',
                });
                return;
            }
            sendResponse(
                await submitAtCoderInMainWorld(tabId, job.request, language),
            );
        })();
        return true;
    }
    if (message.type === 'cph-yosupo-submit-main-world' && sender.tab?.id) {
        const tabId = sender.tab.id;
        void (async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[String(message.jobId ?? '')];
            const language = String(message.language ?? '');
            if (
                !job ||
                !(await isAuthorizedSubmissionAttempt(job, tabId)) ||
                job.request.oj !== 'yosupo' ||
                !/^[a-z0-9-]{1,64}$/i.test(language)
            ) {
                sendResponse({
                    ok: false,
                    status: 0,
                    error: 'Library Checker 提交任务校验失败。',
                });
                return;
            }
            sendResponse(
                await submitYosupoInMainWorld(tabId, job.request, language),
            );
        })();
        return true;
    }
    if (message.type === 'cph-nowcoder-submit-main-world' && sender.tab?.id) {
        const tabId = sender.tab.id;
        void (async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[String(message.jobId ?? '')];
            const languageLabel = String(message.languageLabel ?? '');
            if (
                !job ||
                !(await isAuthorizedSubmissionAttempt(job, tabId)) ||
                job.request.oj !== 'nowcoder' ||
                !languageLabel ||
                languageLabel.length > 200
            ) {
                sendResponse({
                    ok: false,
                    status: 0,
                    error: '牛客提交任务校验失败。',
                });
                return;
            }
            sendResponse(
                await submitNowcoderInMainWorld(
                    tabId,
                    job.request,
                    languageLabel,
                ),
            );
        })();
        return true;
    }
    if (message.type === 'cph-kattis-submit-main-world' && sender.tab?.id) {
        const tabId = sender.tab.id;
        void (async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[String(message.jobId ?? '')];
            const language = String(message.language ?? '');
            if (
                !job ||
                !(await isAuthorizedSubmissionAttempt(job, tabId)) ||
                job.request.oj !== 'kattis' ||
                !language ||
                language.length > 100
            ) {
                sendResponse({
                    ok: false,
                    status: 0,
                    error: 'Kattis 提交任务校验失败。',
                });
                return;
            }
            sendResponse(
                await submitKattisInMainWorld(tabId, job.request, language),
            );
        })();
        return true;
    }
    if (
        message.type === 'cph-nowcoder-practice-submit-main-world' &&
        sender.tab?.id
    ) {
        const tabId = sender.tab.id;
        void (async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[String(message.jobId ?? '')];
            const languageLabel = String(message.languageLabel ?? '');
            const languageValue = String(message.languageValue ?? '');
            if (
                !job ||
                !(await isAuthorizedSubmissionAttempt(job, tabId)) ||
                job.request.oj !== 'nowcoder' ||
                !/^(?:www\.)?nowcoder\.com$/i.test(
                    new URL(job.request.problem.url).hostname,
                ) ||
                !languageLabel ||
                languageLabel.length > 80 ||
                !languageValue ||
                languageValue.length > 40
            ) {
                sendResponse({
                    ok: false,
                    error: '牛客题霸提交任务校验失败。',
                });
                return;
            }
            sendResponse(
                await submitNowcoderPracticeInMainWorld(
                    tabId,
                    job.request,
                    languageValue,
                    languageLabel,
                ),
            );
        })();
        return true;
    }
    if (
        message.type === 'cph-nowcoder-practice-capture-read' &&
        sender.tab?.id
    ) {
        void chrome.scripting
            .executeScript({
                target: { tabId: sender.tab.id },
                world: 'MAIN',
                func: () => {
                    const value = (
                        window as typeof window & {
                            __cphNowcoderCapture?: unknown;
                        }
                    ).__cphNowcoderCapture;
                    return value ?? null;
                },
            })
            .then((results) =>
                sendResponse({
                    ok: Boolean(results[0]?.result),
                    capture: results[0]?.result ?? undefined,
                }),
            )
            .catch((error) =>
                sendResponse({
                    ok: false,
                    error:
                        error instanceof Error
                            ? error.message
                            : '牛客题霸结果捕获不可用。',
                }),
            );
        return true;
    }
    if (
        message.type === 'cph-luogu-submit-main-world' ||
        message.type === 'cph-luogu-stage-official-submit'
    ) {
        sendResponse({
            ok: false,
            status: 0,
            error: '洛谷直接提交功能当前已禁用。',
        });
        return true;
    }
    if (message.type === 'cph-submit-content-ready' && sender.tab?.id) {
        const tabId = sender.tab.id;
        void (async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = Object.values(jobs).find(
                (candidate) => candidate.tabId === tabId,
            );
            if (
                job &&
                !revokedJobIds.has(job.request.jobId) &&
                !isBlockedBeforeAttempt(job) &&
                (job.attemptedAt || !navigationFailedTabs.has(tabId))
            ) {
                await chrome.tabs.sendMessage(tabId, {
                    type: 'cph-submit-job',
                    request: job.request,
                    attemptedAt: job.attemptedAt,
                });
            }
        })();
    }
    if (message.type === 'cph-submit-attempting') {
        const attempt = attemptQueue.then(async () => {
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[message.jobId];
            if (
                socket?.readyState !== WebSocket.OPEN ||
                Date.now() - lastOwnerMessageAt > OWNER_LEASE_MS ||
                !job ||
                job.terminal ||
                revokedJobIds.has(message.jobId) ||
                sender.tab?.id === undefined ||
                job.tabId !== sender.tab?.id ||
                navigationFailedTabs.has(sender.tab?.id ?? -1) ||
                isBlockedBeforeAttempt(job) ||
                !isFreshSubmissionRequest(job.request.createdAt)
            ) {
                sendResponse({ ok: false });
                return;
            }
            // Multiple ready/load notifications may dispatch the same job.
            // Only the first content-script run is allowed to click Submit.
            const existingAttempt =
                job.attemptedAt ?? attemptedJobs.get(message.jobId);
            if (existingAttempt) {
                sendResponse({
                    ok: false,
                    alreadyAttempted: true,
                    attemptedAt: existingAttempt,
                });
                return;
            }
            const now = Date.now();
            job.attemptedAt = new Date(now).toISOString();
            attemptedJobs.set(message.jobId, job.attemptedAt);
            job.diagnosticTimeline = [
                ...(job.diagnosticTimeline ?? []),
                {
                    timestamp: job.attemptedAt,
                    stage: 'attempt_reserved',
                    detail: `tabId=${sender.tab?.id ?? 'unknown'}`,
                },
            ].slice(-MAX_JOB_DIAGNOSTIC_ENTRIES);
            await storageSet(ACTIVE_JOBS_KEY, jobs);
            await sendDiagnostic();
            sendResponse({ ok: true, attemptedAt: job.attemptedAt });
        });
        attemptQueue = attempt.catch(() => undefined);
        return true;
    }
    if (message.type === 'cph-submit-authorize') {
        void (async () => {
            const tabId = sender.tab?.id;
            const jobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            const job = jobs[message.jobId];
            if (
                tabId === undefined ||
                !job ||
                job.attemptedAt !== message.attemptedAt ||
                !(await isAuthorizedSubmissionAttempt(job, tabId))
            ) {
                sendResponse({ ok: false });
                return;
            }
            const current = (
                await storageGet<Record<string, ActiveJob>>(ACTIVE_JOBS_KEY, {})
            )[message.jobId];
            sendResponse({
                ok: Boolean(
                    current &&
                    current.attemptedAt === message.attemptedAt &&
                    current.tabId === tabId &&
                    !current.terminal &&
                    !revokedJobIds.has(message.jobId) &&
                    !navigationFailedTabs.has(tabId) &&
                    isFreshSubmissionRequest(current.request.createdAt),
                ),
            });
        })().catch(() => sendResponse({ ok: false }));
        return true;
    }
    if (message.type === 'cph-submit-diagnostic') {
        const detail = message as {
            jobId?: unknown;
            stage?: unknown;
            detail?: unknown;
        };
        if (
            typeof detail.jobId === 'string' &&
            typeof detail.stage === 'string'
        ) {
            void appendJobDiagnostic(
                detail.jobId,
                detail.stage,
                typeof detail.detail === 'string' ? detail.detail : undefined,
            );
        }
    }
    if (message.type === 'cph-submit-event') {
        const detail = message.event as Partial<SubmissionEvent> & {
            jobId: string;
            state: SubmissionEvent['state'];
        };
        // Every job owns an exact submission id and its own tracking tab.
        // A newer submission for the same problem must not stop older jobs:
        // users often submit again while the first record is still judging.
        void emit(detail.jobId, detail.state, detail);
        if (
            shouldActivateSubmissionTab(detail.state, detail.error?.code) &&
            sender.tab?.id
        ) {
            void chrome.tabs.update(sender.tab.id, { active: true });
        }
    }
    if (message.type === 'cph-add-current-task') {
        void addCurrentTaskToVscode().then(sendResponse);
        return true;
    }
    if (message.type === 'cph-submit-status') {
        sendResponse({
            automatic: true,
            connected: socket?.readyState === WebSocket.OPEN,
        });
        return false;
    }
    return false;
});

const waitForTabComplete = async (
    tabId: number,
    timeoutMs = 30_000,
): Promise<chrome.tabs.Tab> => {
    const current = await chrome.tabs.get(tabId);
    if (current.status === 'complete') return current;
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
            chrome.tabs.onUpdated.removeListener(onUpdated);
            reject(
                new Error('Codeforces 题目页加载超时。'),
            );
        }, timeoutMs);
        const onUpdated = (
            updatedTabId: number,
            changeInfo: chrome.tabs.TabChangeInfo,
            tab: chrome.tabs.Tab,
        ) => {
            if (updatedTabId !== tabId || changeInfo.status !== 'complete')
                return;
            clearTimeout(timeout);
            chrome.tabs.onUpdated.removeListener(onUpdated);
            resolve(tab);
        };
        chrome.tabs.onUpdated.addListener(onUpdated);
    });
};

const fetchContestProblems = async (
    contest: ContestReference,
    listingTab?: chrome.tabs.Tab,
): Promise<ContestProblemLink[]> => {
    if (contest.oj === 'codeforces') {
        const endpoint = `https://codeforces.com/api/contest.standings?contestId=${encodeURIComponent(contest.contestId)}&from=1&count=1`;
        const response = await fetch(endpoint, {
            credentials: 'include',
            cache: 'no-store',
        });
        if (!response.ok)
            throw new Error(
                `获取 Codeforces 比赛题目列表失败（${response.status}）。`,
            );
        return codeforcesProblemUrls(await response.json(), {
            contestId: contest.contestId,
            kind: contest.kind ?? 'contest',
        });
    }
    if (contest.oj === 'nowcoder') {
        const endpoint = `https://ac.nowcoder.com/acm/contest/problem-list?id=${encodeURIComponent(contest.contestId)}`;
        const response = await fetch(endpoint, {
            credentials: 'include',
            cache: 'no-store',
            headers: { 'X-Requested-With': 'XMLHttpRequest' },
        });
        if (!response.ok)
            throw new Error(
                `获取牛客比赛题目列表失败（${response.status}）。`,
            );
        return nowcoderProblemUrls(await response.json(), contest);
    }

    let tab = listingTab;
    let closeTab = false;
    if (tab?.url) {
        const actual = new URL(tab.url);
        const expected = new URL(contest.url);
        if (
            actual.origin !== expected.origin ||
            actual.pathname.replace(/\/$/, '') !==
                expected.pathname.replace(/\/$/, '')
        ) {
            tab = undefined;
        }
    }
    if (!tab) {
        tab = await chrome.tabs.create({ active: false, url: contest.url });
        closeTab = true;
    }
    if (tab.id === undefined)
        throw new Error(`无法打开 ${contest.oj} 比赛页面。`);
    try {
        const loaded = await waitForTabComplete(tab.id);
        if (!loaded.url)
            throw new Error(`${contest.oj} 比赛页面没有可读取的网址。`);
        const [result] = await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: false },
            func: () =>
                Array.from(
                    document.querySelectorAll<HTMLAnchorElement>('a[href]'),
                    (anchor) => anchor.href,
                ),
        });
        return linkedContestProblems(result?.result ?? [], contest);
    } finally {
        if (closeTab) await chrome.tabs.remove(tab.id).catch(() => undefined);
    }
};

const parseContestProblemTab = async (tab: chrome.tabs.Tab, problemUrl: string) => {
    let parsed: Awaited<ReturnType<typeof parseActiveTab>> | undefined;
    for (const delay of [0, 250, 750, 1_500]) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        parsed = await parseActiveTab(tab, problemUrl);
        if (parsed.ok && parsed.task) return parsed;
    }
    return parsed!;
};

const parseContest = async (
    contest: ContestReference,
    listingTab?: chrome.tabs.Tab,
): Promise<{
    ok: boolean;
    tasks?: import('@cph/protocol').ParsedTask[];
    error?: string;
}> => {
    try {
        const problems = await fetchContestProblems(contest, listingTab);
        const batchId = crypto.randomUUID();
        const tasks: import('@cph/protocol').ParsedTask[] = [];
        for (const problem of problems) {
            const tab = await chrome.tabs.create({
                active: false,
                url: problem.url,
            });
            if (tab.id === undefined)
                throw new Error(`无法打开题目 ${problem.index}。`);
            try {
                const loaded = await waitForTabComplete(tab.id);
                const parsed = await parseContestProblemTab(loaded, problem.url);
                if (!parsed.ok || !parsed.task)
                    throw new Error(
                        `${problem.index} ${problem.name}: ${parsed.error ?? 'parsing failed'}`,
                    );
                tasks.push({
                    ...parsed.task,
                    batch: { id: batchId, size: problems.length },
                });
            } finally {
                await chrome.tabs.remove(tab.id).catch(() => undefined);
            }
        }
        return { ok: true, tasks };
    } catch (error) {
        return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
        };
    }
};

const parseCodeforcesContest = (
    contest: import('@cph/protocol').CodeforcesContestReference,
) =>
    parseContest({
        oj: 'codeforces',
        contestId: contest.contestId,
        kind: contest.kind,
        url: `https://codeforces.com/${contest.kind}/${contest.contestId}`,
    });

const parseActiveTab = async (
    targetTab?: chrome.tabs.Tab,
    problemUrl?: string,
): Promise<{
    ok: boolean;
    task?: import('@cph/protocol').ParsedTask;
    error?: string;
}> => {
    try {
        const [activeTab] = targetTab
            ? [targetTab]
            : await chrome.tabs.query({
                  active: true,
                  lastFocusedWindow: true,
              });
        const tab = activeTab;
        if (!tab?.id || !tab.url) throw new Error('没有找到当前网页标签页。');
        if (!/^https?:\/\//i.test(tab.url)) {
            throw new Error('请先打开受支持的在线评测题目页面。');
        }
        const page = (() => {
            const url = new URL(tab.url);
            return `${url.origin}${url.pathname}`;
        })();
        await updateParseDiagnostic('page_ready', { page });
        let parsed:
            | {
                  ok: boolean;
                  task?: import('@cph/protocol').ParsedTask;
                  error?: string;
                  pdfUrl?: string;
                  pdfMetadata?: boolean;
                  diagnostic?: string;
              }
            | undefined;
        try {
            parsed = await chrome.tabs.sendMessage(tab.id, {
                type: 'cph-parse-task',
                problemUrl,
            });
        } catch {
            // No parser has been injected into this page yet.
        }
        // A different exCPH content script may receive but ignore the message,
        // which resolves to undefined instead of rejecting. Inject in both cases.
        if (!parsed) {
            await chrome.scripting.executeScript({
                target: { tabId: tab.id, allFrames: false },
                files: ['dist/parserContentScript.js'],
            });
            // Listener registration can lag just behind executeScript on a
            // freshly navigated or extension-reloaded tab.
            for (const delay of [0, 50, 150]) {
                if (delay)
                    await new Promise((resolve) => setTimeout(resolve, delay));
                try {
                    parsed = await chrome.tabs.sendMessage(tab.id, {
                        type: 'cph-parse-task',
                        problemUrl,
                    });
                    if (parsed) break;
                } catch {
                    // Retry below while the isolated world becomes ready.
                }
            }
        }
        if (
            (new URL(tab.url).hostname.endsWith('pintia.cn') ||
                new URL(tab.url).hostname.endsWith('loj.ac') ||
                new URL(tab.url).hostname.endsWith('libreoj.com') ||
                new URL(tab.url).hostname.endsWith('vjudge.net') ||
                new URL(tab.url).hostname === 'judge.yosupo.jp' ||
                new URL(tab.url).hostname.endsWith('jisuanke.com')) &&
            parsed &&
            !parsed.ok &&
            parsed.error?.includes('parser_outdated')
        ) {
            // SPA judges can update the URL slightly before the statement is
            // committed to the visible DOM.
            for (let attempt = 0; attempt < 20; attempt += 1) {
                await new Promise((resolve) => setTimeout(resolve, 250));
                try {
                    const retry = await chrome.tabs.sendMessage(tab.id, {
                        type: 'cph-parse-task',
                    });
                    if (retry) parsed = retry;
                    if (parsed?.ok) break;
                } catch {
                    break;
                }
            }
        }
        if (!parsed) {
            throw new Error(
                '题目解析器无法启动，请刷新题目页面并确认扩展拥有该网站的访问权限。',
            );
        }
        if (
            !parsed.ok &&
            parsed.error === 'pdf_statement' &&
            parsed.pdfUrl &&
            parsed.task
        ) {
            await updateParseDiagnostic('pdf_loading', { page });
            const pdfUrl = new URL(parsed.pdfUrl, tab.url);
            if (!allowedPdfStatementUrl(pdfUrl, new URL(tab.url))) {
                throw new Error('PDF 题面地址不属于当前评测网站，已停止下载。');
            }
            await chrome.scripting.executeScript({
                target: { tabId: tab.id, allFrames: false },
                files: ['dist/pdfParserContentScript.js'],
            });
            const pdfResult = (await withTimeout(
                chrome.tabs.sendMessage(tab.id, {
                    type: 'cph-parse-pdf-statement',
                    pdfUrl: pdfUrl.href,
                    problemIndex: parsed.task.cph.oj === 'codeforces' ? parsed.task.cph.index : undefined,
                }),
                60_000,
                'PDF 解析超过 60 秒，已停止本次添加。',
            )) as
                | {
                      ok: true;
                      tests: Array<{ input: string; output: string }>;
                      name?: string;
                      timeLimit?: number;
                      memoryLimit?: number;
                  }
                | { ok: false; error: string };
            if (!pdfResult.ok) throw new Error(pdfResult.error);
            await updateParseDiagnostic('page_ready', {
                page,
                testCount: pdfResult.tests.length,
                message: 'PDF 样例提取完成，正在发送到 VS Code。',
            });
            parsed = {
                ok: true,
                task: { ...parsed.task, tests: pdfResult.tests,
                    ...(parsed.pdfMetadata ? {
                        name: pdfResult.name ?? parsed.task.name,
                        timeLimit: pdfResult.timeLimit ?? parsed.task.timeLimit,
                        memoryLimit: pdfResult.memoryLimit ?? parsed.task.memoryLimit,
                    } : {}),
                },
            };
        }
        if (!parsed?.ok || !parsed.task) {
            throw new Error(
                humanizeParseError(parsed?.error, parsed?.diagnostic),
            );
        }
        return { ok: true, task: parsed.task };
    } catch (error) {
        return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
        };
    }
};

const humanizeParseError = (error?: string, diagnostic?: string): string => {
    if (!error) return '无法解析当前题目页面。';
    if (error.includes('unsupported_problem_url'))
        return '当前页面不是受支持的题目地址。';
    if (error.includes('parser_outdated')) {
        const stage = error
            .replace(/^.*?parser_outdated:\s*/i, '')
            .trim()
            .slice(0, 240);
        return `题目网页结构已经变化，当前解析器需要更新。${stage ? ` 失败位置：${stage}` : ''}${diagnostic ? ` 结构诊断：${diagnostic}` : ''}`;
    }
    if (error.includes('title and paired samples'))
        return '没有找到题目名称和完整样例，请确认题目内容已经加载完成。';
    if (/^[\x00-\x7F]+$/.test(error))
        return '题目解析失败，网页结构可能已经变化。';
    return error;
};

chrome.webNavigation.onErrorOccurred.addListener((details) => {
    if (details.frameId !== 0 || details.tabId < 0) return;
    // Block an unattempted job synchronously, before a fast page reload can
    // race the asynchronous error event and trigger its submit handler.
    navigationFailedTabs.add(details.tabId);
    void (async () => {
        const jobs = await storageGet<Record<string, ActiveJob>>(
            ACTIVE_JOBS_KEY,
            {},
        );
        let job = Object.values(jobs).find(
            (candidate) => candidate.tabId === details.tabId,
        );
        if (!job || job.terminal) return;

        if (details.error === 'net::ERR_ABORTED') {
            // QOJ replaces its submissions page with the exact result page
            // after the receipt is known. Chrome reports the superseded load
            // as ERR_ABORTED, so allow the submitted event/diagnostic queue to
            // settle before deciding whether this is a real failure.
            await new Promise((resolve) => setTimeout(resolve, 250));
            const refreshedJobs = await storageGet<Record<string, ActiveJob>>(
                ACTIVE_JOBS_KEY,
                {},
            );
            job = refreshedJobs[job.request.jobId] ?? job;
            if (shouldIgnoreSubmissionNavigationError(details.error, job)) {
                await appendJobDiagnostic(
                    job.request.jobId,
                    'navigation_abort_ignored',
                    `receiptConfirmed=${hasConfirmedSubmissionReceipt(job)};url=${details.url}`,
                );
                return;
            }
        }

        const issue = classifyDomesticOjNavigationError(
            job.request.oj,
            details.error,
        );
        if (!issue) {
            await emit(job.request.jobId, 'needs_user_action', {
                error: {
                    code: 'submission_page_navigation_failed',
                    message: `提交页加载失败（${details.error}），请打开浏览器标签页检查网站或网络连接。`,
                    retryable: true,
                },
            });
            return;
        }
        const previous = job.events[job.events.length - 1];
        if (
            previous?.state === 'needs_user_action' &&
            previous.error?.code === issue.code
        )
            return;

        await emit(job.request.jobId, 'needs_user_action', {
            error: {
                code: issue.code,
                message: issue.message,
                retryable: true,
            },
        });
    })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
    navigationFailedTabs.delete(tabId);
});

chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId === 0) void throttleQojPolling(details.tabId);
});

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId === 0) void dispatchJobToTab(details.tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete') void dispatchJobToTab(tabId);
});

chrome.runtime.onInstalled.addListener(() => void bootstrap());
chrome.runtime.onStartup.addListener(() => void bootstrap());
setInterval(() => {
    void refreshStalledResultTabs();
}, SUBMISSION_REFRESH_CHECK_INTERVAL_MS);
setInterval(() => {
    if (
        socket?.readyState === WebSocket.OPEN &&
        Date.now() - lastOwnerMessageAt > OWNER_LEASE_MS
    ) {
        void discardUnsubmittedJobsWithoutOwner();
    }
}, 5_000);
void bootstrap();
