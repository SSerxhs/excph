import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import {
    fetchStatusPage,
    findSubmitButton,
    parseBytes,
    parseMilliseconds,
    selectOptions,
    setNativeValue,
    wait,
} from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

const LANGUAGE_TEXT = /(c\+\+|g\+\+|cpp|python|pypy|rust)/i;
const LANGUAGE_OPTION_SELECTOR = [
    '#jsCodeEditor [data-language]',
    '#jsCodeEditor [data-lang]',
    '#jsCodeEditor [data-value]',
    '.language-list [data-value]',
    '.el-select-dropdown__item',
    '[role="option"]',
    '#jsCodeEditor .subject-eidt-header .btn-group ul.dropdown-menu li',
].join(', ');

export class NowcoderAdapter implements OjAdapter {
    public readonly id = 'nowcoder' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'ac.nowcoder.com' ||
            /^(?:www\.)?nowcoder\.com$/i.test(url.hostname)
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        return request.problem.url;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        if (isNowcoderPractice(context.location)) {
            const uuid = practiceUuid(context.location);
            if (!uuid)
                throw new Error(
                    'adapter_outdated: 牛客题霸地址中没有有效的题目编号。',
                );
            const response = await fetch(`/practice/terminal/${uuid}`, {
                credentials: 'include',
                cache: 'no-store',
                headers: { 'X-Requested-With': 'XMLHttpRequest' },
            });
            if (!response.ok)
                throw new Error(
                    `adapter_outdated: 牛客语言接口返回 ${response.status}。`,
                );
            const payload = (await response.json()) as {
                data?: {
                    codingProblem?: {
                        limitLang?: Array<number | string>;
                        limitLangStr?: string[];
                    };
                };
            };
            const values = payload.data?.codingProblem?.limitLang ?? [];
            const labels = payload.data?.codingProblem?.limitLangStr ?? [];
            const options = labels.flatMap((label, index) => {
                const value = values[index];
                return value !== undefined && label.trim()
                    ? [{ value: String(value), label: label.trim() }]
                    : [];
            });
            this.languageCache = updateLanguageCache(
                this.languageCache,
                options,
            );
            return this.languageCache.options;
        }
        const native = findLanguageSelect(context.document);
        let options = native
            ? selectOptions(native)
            : collectCustomLanguageOptions(context.document);
        if (!native && options.length === 0) {
            const trigger = context.document.querySelector<HTMLElement>(
                '#jsCodeEditor .language-select, #jsCodeEditor .el-select, #jsCodeEditor [class*="langue"], #jsCodeEditor .subject-eidt-header .btn-group button.dropdown-toggle',
            );
            trigger?.click();
            if (trigger) {
                for (
                    let attempt = 0;
                    attempt < 10 && options.length === 0;
                    attempt += 1
                ) {
                    await wait(100);
                    options = collectCustomLanguageOptions(context.document);
                }
            }
        }
        this.languageCache = updateLanguageCache(this.languageCache, options);
        return this.languageCache.options;
    }

    public selectLanguage = selectLanguageOption;

    public async submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        const language = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!language) {
            throw new Error('language_unavailable: 牛客当前不支持这种语言。');
        }

        if (isNowcoderPractice(context.location)) {
            if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
                throw new Error(
                    'adapter_outdated: 牛客题霸页面提交桥接不可用。',
                );
            }
            await context.assertCanCommit?.();
            const result = (await chrome.runtime.sendMessage({
                type: 'cph-nowcoder-practice-submit-main-world',
                jobId: request.jobId,
                languageValue: language.value,
                languageLabel: language.label,
            })) as {
                ok: boolean;
                clicked?: boolean;
                needsUserAction?: boolean;
                error?: string;
                diagnostic?: Record<string, unknown>;
            };
            if (result.ok && result.clicked) return null;
            const diagnostic = result.diagnostic
                ? `（安全诊断：${JSON.stringify(result.diagnostic)}）`
                : '';
            if (result.needsUserAction) {
                throw new Error(
                    `needs_user_action: ${result.error ?? '牛客要求完成页面验证。'}${diagnostic}`,
                );
            }
            throw new Error(
                `adapter_outdated: ${result.error ?? '牛客题霸页面没有完成源码写入。'}${diagnostic}`,
            );
        }

        const native = findLanguageSelect(context.document);
        if (native) {
            setNativeValue(native, language.value);
        } else {
            const option = findCustomLanguageElement(
                context.document,
                language.value,
                language.label,
            );
            if (!option) {
                throw new Error(
                    'adapter_outdated: 牛客语言选项的网页结构已经变化。',
                );
            }
            option.click();
        }

        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
            throw new Error('adapter_outdated: 牛客页面提交桥接不可用。');
        }
        await context.assertCanCommit?.();
        const result = (await chrome.runtime.sendMessage({
            type: 'cph-nowcoder-submit-main-world',
            jobId: request.jobId,
            languageLabel: language.label,
        })) as {
            ok: boolean;
            status: number;
            submissionId?: string;
            detailUrl?: string;
            needsUserAction?: boolean;
            error?: string;
            diagnostic?: string;
        };
        const diagnostic = result.diagnostic
            ? `（诊断：${result.diagnostic}）`
            : '';
        if (result.submissionId && result.detailUrl) {
            return {
                jobId: request.jobId,
                submissionId: result.submissionId,
                detailUrl: result.detailUrl,
            };
        }
        if (result.needsUserAction) {
            throw new Error(
                `needs_user_action: ${result.error ?? '牛客要求完成页面验证。'}${diagnostic}`,
            );
        }
        // A missing/5xx response is ambiguous: the official click may already
        // have reached Nowcoder. Let the attempted-job path read the
        // document-start capture once more and never click a second time.
        if (result.status === 0 || result.status >= 500) return null;
        throw new Error(
            `submit_failed: ${result.error ?? `牛客提交失败（状态码 ${result.status}）。`}${diagnostic}`,
        );
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        return findNowcoderReceipt(request, context.document, context.location);
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        for (let attempt = 0; attempt < 40; attempt += 1) {
            const capture = await readNowcoderCapture();
            const submissionId = capture?.receipt?.submissionId;
            if (submissionId) {
                return {
                    jobId: request.jobId,
                    submissionId,
                    detailUrl: isNowcoderPractice(context.location)
                        ? `${context.location.origin}/completeSubmissionInfo?submissionId=${encodeURIComponent(submissionId)}`
                        : `${context.location.origin}/acm/contest/view-submission?submissionId=${encodeURIComponent(submissionId)}`,
                };
            }
            if (attempt + 1 < 40) await wait(500);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        if (isNowcoderPractice(context.location)) {
            for (let attempt = 0; attempt < 360; attempt += 1) {
                const capture = await readNowcoderCapture();
                const result = capture?.results[receipt.submissionId];
                const parsed = parseNowcoderPracticeResult(result);
                yield {
                    protocolVersion: 1,
                    jobId: receipt.jobId,
                    state: parsed.state,
                    submissionId: receipt.submissionId,
                    verdict: parsed.verdict,
                    score: parsed.score,
                    testNumber: parsed.testNumber,
                    testTotal: parsed.testTotal,
                    timeMs: parsed.timeMs,
                    memoryBytes: parsed.memoryBytes,
                    detailUrl: receipt.detailUrl,
                };
                if (parsed.state !== 'judging') return;
                await wait(1000);
            }
            throw new Error('verdict_timeout');
        }
        for (let attempt = 0; attempt < 240; attempt += 1) {
            const statusUrl = new URL(
                '/nccommon/status',
                context.location.origin,
            );
            statusUrl.searchParams.set('submissionId', receipt.submissionId);
            statusUrl.searchParams.set('tagId', '4');
            statusUrl.searchParams.set('subTagId', '1');
            statusUrl.searchParams.set('selfType', '8');
            statusUrl.searchParams.set('lang', 'zh-CN');
            const csrf = context.document.cookie
                .split(';')
                .map((part) => part.trim().split('='))
                .find(([name]) => name === 'csrf_token')?.[1];
            if (csrf)
                statusUrl.searchParams.set('token', decodeURIComponent(csrf));
            const response = await fetchStatusPage(statusUrl, {
                credentials: 'include',
                cache: 'no-store',
            });
            if (!response.ok) throw new Error(`status_http_${response.status}`);
            const event = parseNowcoderStatusPayload(
                await response.json(),
                receipt,
            );
            yield event;
            if (event.state !== 'judging') return;
            await wait(750);
        }
        throw new Error('verdict_timeout');
    }
}

type NowcoderCaptureResult = {
    status?: number | string;
    verdict?: string;
    desc?: string;
    memo?: string;
    time?: number | string;
    timeUsed?: number | string;
    memory?: number | string;
    memoryUsed?: number | string;
    judgeReplyDesc?: string;
    timeConsumption?: number | string;
    memoryConsumption?: number | string;
    rightCaseNum?: number | string;
    allCaseNum?: number | string;
    rightHundredRate?: number | string;
};

type NowcoderCapture = {
    receipt?: { submissionId: string };
    results: Record<string, NowcoderCaptureResult>;
};

const readNowcoderCapture = async (): Promise<NowcoderCapture | null> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage)
        return null;
    const response = (await chrome.runtime.sendMessage({
        type: 'cph-nowcoder-practice-capture-read',
    })) as { ok?: boolean; capture?: NowcoderCapture };
    return response.ok && response.capture ? response.capture : null;
};

const numericMetric = (
    value: number | string | undefined,
): number | undefined => {
    const parsed = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

export const parseNowcoderPracticeResult = (
    result?: NowcoderCaptureResult,
): {
    state: 'judging' | 'accepted' | 'rejected';
    verdict: string;
    score?: number;
    testNumber?: number;
    testTotal?: number;
    timeMs?: number;
    memoryBytes?: number;
} => {
    if (!result) return { state: 'judging', verdict: '等待牛客返回评测结果' };
    const status = Number(result.status);
    const text = [
        result.judgeReplyDesc,
        result.verdict,
        result.desc,
        result.memo,
    ]
        .filter((value): value is string => Boolean(value?.trim()))
        .join(' ')
        .trim();
    const parsed =
        status === 0 || status === 1 || status === 2
            ? { state: 'judging' as const, verdict: text || '正在评测' }
            : parseNowcoderStatus(text || `状态 ${result.status ?? '未知'}`);
    const timeRaw = result.timeConsumption ?? result.timeUsed ?? result.time;
    const memoryRaw =
        result.memoryConsumption ?? result.memoryUsed ?? result.memory;
    const timeMs =
        typeof timeRaw === 'string' && /[a-z]/i.test(timeRaw)
            ? parseMilliseconds(timeRaw)
            : numericMetric(timeRaw);
    const memoryBytes =
        typeof memoryRaw === 'string' && /[a-z]/i.test(memoryRaw)
            ? parseBytes(memoryRaw)
            : numericMetric(memoryRaw) !== undefined
              ? Math.round(numericMetric(memoryRaw)! * 1024)
              : undefined;
    return {
        state: parsed.state,
        verdict: parsed.verdict,
        score: numericMetric(result.rightHundredRate),
        testNumber: numericMetric(result.rightCaseNum),
        testTotal: numericMetric(result.allCaseNum),
        timeMs,
        memoryBytes,
    };
};

const practiceUuid = (location: Location): string | undefined =>
    location.pathname.match(/^\/practice\/([a-f0-9]{32})\/?$/i)?.[1];

const isNowcoderPractice = (location: Location): boolean =>
    /^(?:www\.)?nowcoder\.com$/i.test(location.hostname) &&
    Boolean(practiceUuid(location));

const findLanguageSelect = (document: Document): HTMLSelectElement | null =>
    document.querySelector<HTMLSelectElement>(
        '#jsCodeEditor select, select[name="language"], select[data-language]',
    );

const collectCustomLanguageOptions = (document: Document): LanguageOption[] =>
    Array.from(document.querySelectorAll<HTMLElement>(LANGUAGE_OPTION_SELECTOR))
        .map((element) => ({
            value:
                element.dataset.language ??
                element.dataset.lang ??
                element.dataset.value ??
                element.getAttribute('value') ??
                element.textContent?.trim() ??
                '',
            label: element.textContent?.trim() ?? '',
        }))
        .filter(
            (option, index, values) =>
                Boolean(option.value && LANGUAGE_TEXT.test(option.label)) &&
                values.findIndex(
                    (candidate) => candidate.value === option.value,
                ) === index,
        );

const findCustomLanguageElement = (
    document: Document,
    value: string,
    label: string,
): HTMLElement | undefined =>
    Array.from(
        document.querySelectorAll<HTMLElement>(LANGUAGE_OPTION_SELECTOR),
    ).find(
        (element) =>
            element.dataset.language === value ||
            element.dataset.lang === value ||
            element.dataset.value === value ||
            element.getAttribute('value') === value ||
            element.textContent?.trim() === label,
    );

const fillNowcoderSource = (document: Document, sourceCode: string): void => {
    const textarea = document.querySelector<HTMLTextAreaElement>(
        '#jsCodeEditor .CodeMirror textarea, #jsCodeEditor textarea:not([data-type])',
    );
    const codeMirrorHost = textarea?.closest('.CodeMirror') as
        | (HTMLElement & {
              CodeMirror?: { setValue(value: string): void; save?(): void };
          })
        | null;
    if (codeMirrorHost?.CodeMirror) {
        codeMirrorHost.CodeMirror.setValue(sourceCode);
        codeMirrorHost.CodeMirror.save?.();
        return;
    }
    if (textarea) {
        setNativeValue(textarea, sourceCode);
        textarea.dispatchEvent(
            new InputEvent('input', {
                bubbles: true,
                inputType: 'insertText',
                data: sourceCode,
            }),
        );
        return;
    }
    const monaco = document.querySelector<HTMLElement>(
        '#jsCodeEditor .monaco-editor',
    ) as
        | (HTMLElement & {
              editor?: { getModel?(): { setValue(value: string): void } };
          })
        | null;
    const model = monaco?.editor?.getModel?.();
    if (model) {
        model.setValue(sourceCode);
        return;
    }
    throw new Error('adapter_outdated: 没有找到牛客源码编辑器。');
};

const findNowcoderSubmitButton = (document: Document): HTMLElement | null => {
    const root = document.querySelector('#jsCodeEditor') ?? document;
    return (
        Array.from(root.querySelectorAll<HTMLElement>('button, a')).find(
            (element) =>
                /^(保存并提交|提交代码|提交|submit)$/i.test(
                    element.textContent?.trim() ?? '',
                ),
        ) ?? findSubmitButton(root)
    );
};

const findNowcoderStatusRoot = (
    document: Document,
    submissionId: string,
): HTMLElement | null =>
    document.querySelector<HTMLElement>(
        `[data-submission="${submissionId}"], [data-submission-id="${submissionId}"], .code-submit-result`,
    );

export const parseNowcoderStatus = (
    text: string,
): {
    state: 'judging' | 'accepted' | 'rejected';
    verdict: string;
    testNumber?: number;
} => {
    const normalized = text.trim();
    const verdict =
        normalized.match(
            /(Accepted|答案正确|Wrong Answer|答案错误|Compilation Error|编译错误|Time Limit Exceeded|运行超时|超时|Memory Limit Exceeded|内存超限|Runtime Error|运行时错误|运行错误|段错误|非零返回|浮点错误|输出超限|内部错误|Running|Judging|判题中|等待评测)/i,
        )?.[1] ?? normalized;
    const testNumber = normalized.match(
        /(?:test|测试点|用例)\s*#?\s*(\d+)/i,
    )?.[1];
    const state = /accepted|答案正确|通过/i.test(verdict)
        ? 'accepted'
        : /running|judging|正在判题|判题中|等待评测|编译中|队列/i.test(verdict)
          ? 'judging'
          : normalizeVerdict(verdict);
    return {
        state,
        verdict: verdict || 'Judging',
        testNumber: testNumber ? Number(testNumber) : undefined,
    };
};

export const parseNowcoderStatusPayload = (
    payload: unknown,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> => {
    const root = (payload ?? {}) as Record<string, unknown>;
    const data =
        root.data && typeof root.data === 'object'
            ? (root.data as Record<string, unknown>)
            : root;
    const text = [
        data.desc,
        data.judgeReplyDesc,
        data.memo,
        data.timeConsumption,
        data.memoryConsumption,
    ]
        .filter((value) => value !== undefined && value !== null)
        .join(' ');
    const status = Number(data.status);
    const parsed =
        status === 0 || status === 1 || status === 2
            ? {
                  state: 'judging' as const,
                  verdict: String(data.desc ?? '正在评测'),
                  testNumber: undefined,
              }
            : parseNowcoderStatus(text);
    const numericTime = Number(data.timeConsumption);
    const numericMemory = Number(data.memoryConsumption);
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state: parsed.state,
        submissionId: receipt.submissionId,
        verdict: parsed.verdict,
        testNumber: parsed.testNumber,
        timeMs: Number.isFinite(numericTime)
            ? numericTime
            : parseMilliseconds(text),
        memoryBytes: Number.isFinite(numericMemory)
            ? Math.round(numericMemory * 1024)
            : parseBytes(text),
        detailUrl: receipt.detailUrl,
    };
};

export const findNowcoderReceipt = (
    request: SubmissionRequest,
    document: Document,
    location: Location,
): SubmissionReceipt | null => {
    const element = document.querySelector<HTMLElement>(
        '[data-submission-id], [data-submission]',
    );
    const submissionId =
        element?.dataset.submissionId ??
        element?.dataset.submission ??
        location.href.match(
            /[?&#](?:submissionId|submission)=([A-Za-z0-9_-]+)/i,
        )?.[1] ??
        document.body?.innerText.match(
            /(?:本次提交\s*id|submission\s*id)\s*[:：]?\s*([A-Za-z0-9_-]+)/i,
        )?.[1];
    if (!submissionId) return null;
    return {
        jobId: request.jobId,
        submissionId,
        detailUrl: `${location.origin}/acm/contest/view-submission?submissionId=${encodeURIComponent(submissionId)}`,
    };
};
