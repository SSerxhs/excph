import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageId,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import {
    findSubmitButton,
    parseBytes,
    parseMilliseconds,
    setNativeValue,
    wait,
} from './dom';
import {
    updateLanguageCache,
    type AdapterPageFailure,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

const PTA_PROBLEM_UNAVAILABLE =
    /题目不存在|找不到(?:该|此)?题目|problem (?:does not exist|not found|is unavailable)/i;
const EXCPH_LANGUAGES: LanguageId[] = [
    'cpp',
    'python',
    'rust',
    'c',
    'js',
    'java',
    'ruby',
    'csharp',
    'go',
    'haskell',
];

export class PtaAdapter implements OjAdapter {
    public readonly id = 'pta' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'pintia.cn' || url.hostname.endsWith('.pintia.cn')
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        const original = new URL(request.problem.url);
        const problemSetId = request.problem.contestId;
        if (!problemSetId) {
            throw new Error('unsupported_problem_url: PTA 题目集信息缺失');
        }
        const url = new URL(
            `/problem-sets/${problemSetId}/exam/problems/type/7`,
            original.origin,
        );
        url.searchParams.set('problemSetProblemId', request.problem.id);
        return url.href;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const options = collectPtaLanguages(context.document);
        this.languageCache = updateLanguageCache(this.languageCache, options);
        return this.languageCache.options;
    }

    public selectLanguage = selectLanguageOption;

    public async preflight(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<AdapterPageFailure | null> {
        if (!ptaProblemMatches(context.location, request)) {
            return {
                code: 'wrong_page',
                message: 'PTA 页面未打开指定题目。',
                retryable: true,
            };
        }
        for (let attempt = 0; attempt < 40; attempt += 1) {
            if (ptaProblemUnavailable(context.document)) {
                return {
                    code: 'problem_unavailable',
                    message:
                        '指定 PTA 题目不可用，请更新关联的题目网址后重新提交。',
                    retryable: false,
                };
            }
            if (findPtaCompilerTrigger(context.document)) return null;
            if (attempt + 1 < 40) await wait(250);
        }
        return {
            code: 'adapter_outdated',
            message:
                'PTA 未加载编译器和编辑器控件（阶段：problem_load）。',
            retryable: true,
        };
    }

    public async submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        if (!ptaProblemMatches(context.location, request)) {
            throw new Error(
                'wrong_page: PTA 页面未打开指定题目。',
            );
        }
        let language = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        let compiler = findPtaCompilerTrigger(context.document);
        // The direct problem URL first mounts the PTA shell and then loads the
        // selected programming problem asynchronously. webNavigation complete
        // can therefore precede the React compiler/editor controls by seconds.
        for (let attempt = 0; !compiler && attempt < 40; attempt += 1) {
            await wait(250);
            compiler = findPtaCompilerTrigger(context.document);
            language = this.selectLanguage(
                request.language,
                await this.loadLanguages(context),
                request.languagePreferences,
            );
        }
        if (!language) {
            if (compiler) {
                openPtaCompilerSelect(compiler);
                for (let attempt = 0; attempt < 50; attempt += 1) {
                    await wait(100);
                    const options = collectPtaLanguages(context.document);
                    if (options.length > 0) {
                        this.languageCache = updateLanguageCache(
                            this.languageCache,
                            options,
                        );
                        break;
                    }
                    // React Select may discard the first synthetic press while
                    // its async problem/editor state is still settling.
                    if ((attempt + 1) % 10 === 0) {
                        compiler = findPtaCompilerTrigger(context.document);
                        if (compiler) openPtaCompilerSelect(compiler);
                    }
                }
            }
        }
        const selected = this.selectLanguage(
            request.language,
            this.languageCache?.options ?? [],
            request.languagePreferences,
        );
        if (!selected) {
            throw new Error(
                `language_unavailable: PTA 当前不支持这种语言；${ptaEditorDiagnostic(context.document)}`,
            );
        }
        const option = findPtaLanguageElement(
            context.document,
            selected.value,
            selected.label,
        );
        if (!option) {
            throw new Error('adapter_outdated: PTA 编译器选项已经消失。');
        }
        option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        option.click();
        await wait(100);
        fillPtaSource(context.document, request.sourceCode);
        let submit = findPtaSubmitButton(context.document);
        for (
            let attempt = 0;
            (!submit || ptaButtonDisabled(submit)) && attempt < 20;
            attempt += 1
        ) {
            await wait(100);
            submit = findPtaSubmitButton(context.document);
        }
        if (!submit || ptaButtonDisabled(submit)) {
            throw new Error(
                'adapter_outdated: PTA 提交按钮尚未就绪（阶段=编辑器）。',
            );
        }
        await armPtaSubmissionCapture(request.jobId);
        await context.assertCanCommit?.();
        submit.click();
        const captured = await readPtaSubmissionCapture(request.jobId);
        if (captured) {
            return {
                jobId: request.jobId,
                submissionId: captured,
                detailUrl: `https://pintia.cn/problem-sets/${request.problem.contestId}/exam/submissions/${captured}`,
            };
        }
        return null;
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        return findPtaReceipt(request, context.document, context.location);
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const receipt = findPtaReceipt(
                request,
                context.document,
                context.location,
            );
            if (receipt) return receipt;
            if (attempt + 1 < 20) await wait(500);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let terminalFallback:
            Omit<SubmissionEvent, 'sequence' | 'timestamp'> | undefined;
        let terminalFallbackAttempts = 0;
        for (let attempt = 0; attempt < 240; attempt += 1) {
            const pageResult = await readPtaSubmissionResult(receipt);
            const pageEvent = parsePtaSubmissionPayload(
                pageResult?.payload,
                receipt,
            );
            if (pageEvent) {
                yield pageEvent;
                if (pageEvent.state !== 'judging') return;
                await wait(1000);
                continue;
            }
            const exactDetailPage = new URL(context.location.href).pathname
                .replace(/\/$/, '')
                .endsWith(`/exam/submissions/${receipt.submissionId}`);
            const event = parsePtaStatusDocument(
                context.document,
                receipt,
                exactDetailPage,
            );
            if (event) {
                if (event.state === 'judging') {
                    yield event;
                } else if (
                    event.timeMs !== undefined ||
                    event.memoryBytes !== undefined ||
                    event.score !== undefined
                ) {
                    yield event;
                    return;
                } else {
                    terminalFallback = event;
                    terminalFallbackAttempts += 1;
                    // PTA can briefly rate-limit the exact result API while
                    // its own detail page is loading. Give the structured API
                    // several low-frequency chances before returning the DOM
                    // verdict without resource usage.
                    if (terminalFallbackAttempts >= 6) {
                        yield terminalFallback;
                        return;
                    }
                }
            }
            await wait(pageResult?.status === 429 ? 2500 : 1500);
        }
        if (terminalFallback) {
            yield terminalFallback;
            return;
        }
        throw new Error('verdict_timeout');
    }
}

const armPtaSubmissionCapture = async (jobId: string): Promise<void> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    await chrome.runtime
        .sendMessage({ type: 'cph-pta-arm-submission-capture', jobId })
        .catch(() => undefined);
};

const readPtaSubmissionResult = async (
    receipt: SubmissionReceipt,
): Promise<
    { ok?: boolean; payload?: unknown; status?: number } | undefined
> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage)
        return undefined;
    return chrome.runtime
        .sendMessage({
            type: 'cph-pta-read-submission-result',
            jobId: receipt.jobId,
            submissionId: receipt.submissionId,
        })
        .catch(() => undefined);
};

const readPtaSubmissionCapture = async (
    jobId: string,
): Promise<string | undefined> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage)
        return undefined;
    for (let attempt = 0; attempt < 20; attempt += 1) {
        await wait(250);
        const result = await chrome.runtime
            .sendMessage({ type: 'cph-pta-read-submission-capture', jobId })
            .catch(() => undefined);
        const submissionId = String(result?.submissionId ?? '');
        if (/^[A-Za-z0-9_-]+$/.test(submissionId)) return submissionId;
    }
    return undefined;
};

const PTA_LANGUAGE_SELECTOR = [
    '[data-compiler]',
    '[data-compiler-id]',
    '.compiler-select__option',
    '.select__option',
    '[class*="compiler-select"] [role="option"]',
    '[class*="select__menu"] [role="option"]',
    '[role="listbox"] [role="option"]',
].join(', ');

export const collectPtaLanguages = (document: Document): LanguageOption[] =>
    Array.from(document.querySelectorAll<HTMLElement>(PTA_LANGUAGE_SELECTOR))
        .map((element) => ({
            value:
                element.dataset.compiler ??
                element.dataset.compilerId ??
                element.getAttribute('value') ??
                element.getAttribute('data-value') ??
                element.textContent?.trim() ??
                '',
            label: element.textContent?.trim() ?? '',
        }))
        .filter(
            (option, index, all) =>
                Boolean(
                    option.value &&
                    EXCPH_LANGUAGES.some((language) =>
                        selectLanguageOption(language, [option]),
                    ),
                ) &&
                all.findIndex(
                    (candidate) => candidate.value === option.value,
                ) === index,
        );

const PTA_COMPILER_TRIGGER_SELECTOR = [
    '[data-e2e="code-editor-input"] .compiler-select__control',
    '[data-e2e="code-editor-input"] .select__control',
    '[data-e2e="code-editor-input"] input[id^="react-select-"][role="combobox"]',
    '.compiler-select',
    '[class*="compiler-select__control"]',
    '[aria-label*="compiler" i]',
    '[aria-label*="编译器"]',
].join(', ');

const ptaElementVisible = (element: HTMLElement): boolean => {
    if (element.closest('[hidden], [aria-hidden="true"]')) return false;
    const style =
        element.ownerDocument.defaultView?.getComputedStyle?.(element);
    return style?.display !== 'none' && style?.visibility !== 'hidden';
};

export const findPtaCompilerTrigger = (
    document: Document,
): HTMLElement | null => {
    const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(PTA_COMPILER_TRIGGER_SELECTOR),
    );
    return (
        candidates.filter(ptaElementVisible).at(-1) ?? candidates.at(-1) ?? null
    );
};

const openPtaCompilerSelect = (compiler: HTMLElement): void => {
    compiler.focus();
    const view = compiler.ownerDocument.defaultView;
    const PointerEventConstructor = view?.PointerEvent;
    if (PointerEventConstructor) {
        compiler.dispatchEvent(
            new PointerEventConstructor('pointerdown', { bubbles: true }),
        );
    }
    compiler.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    compiler.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    compiler.click();
    const input =
        (compiler.matches('input[role="combobox"]') ? compiler : null) ??
        compiler.querySelector<HTMLElement>('input[role="combobox"]');
    input?.focus();
    input?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
};

const findPtaLanguageElement = (
    document: Document,
    value: string,
    label: string,
): HTMLElement | undefined =>
    Array.from(
        document.querySelectorAll<HTMLElement>(PTA_LANGUAGE_SELECTOR),
    ).find(
        (element) =>
            element.dataset.compiler === value ||
            element.dataset.compilerId === value ||
            element.getAttribute('data-value') === value ||
            element.getAttribute('value') === value ||
            element.textContent?.trim() === label,
    );

const fillPtaSource = (document: Document, sourceCode: string): void => {
    const textarea = document.querySelector<HTMLTextAreaElement>(
        '.monaco-editor textarea, .CodeMirror textarea, textarea[aria-label*="code" i], textarea[name="program"]',
    );
    const codeMirror = textarea?.closest('.CodeMirror') as
        | (HTMLElement & {
              CodeMirror?: { setValue(value: string): void; save?(): void };
          })
        | null;
    if (codeMirror?.CodeMirror) {
        codeMirror.CodeMirror.setValue(sourceCode);
        codeMirror.CodeMirror.save?.();
        return;
    }
    if (textarea) {
        setNativeValue(textarea, sourceCode);
        textarea.dispatchEvent(new InputEvent('input', { bubbles: true }));
        return;
    }
    const editorRoot =
        document.querySelector('[data-e2e="code-editor-input"]') ?? document;
    const editable = Array.from(
        editorRoot.querySelectorAll<HTMLElement>(
            '.cm-content[contenteditable="true"], .cm-content[contenteditable=""]',
        ),
    ).at(-1);
    if (editable) {
        editable.focus();
        const selection = document.defaultView?.getSelection?.();
        const range = document.createRange();
        range.selectNodeContents(editable);
        selection?.removeAllRanges();
        selection?.addRange(range);
        const inserted = document.execCommand?.(
            'insertText',
            false,
            sourceCode,
        );
        if (!inserted) editable.textContent = sourceCode;
        editable.dispatchEvent(
            new InputEvent('input', {
                bubbles: true,
                data: sourceCode,
                inputType: 'insertText',
            }),
        );
        const editorLines = editable.querySelectorAll('.cm-line');
        const visibleSource =
            editorLines.length > 0
                ? Array.from(editorLines)
                      .map((line) => line.textContent ?? '')
                      .join('\n')
                : (editable.innerText ?? editable.textContent ?? '');
        const current = visibleSource
            .replace(/\r\n?/g, '\n')
            .replace(/\n$/, '');
        if (current === sourceCode.replace(/\r\n?/g, '\n').replace(/\n$/, ''))
            return;
        throw new Error('adapter_outdated: PTA 源码编辑器拒绝了写入。');
    }
    throw new Error('adapter_outdated: 没有找到 PTA 源码编辑器。');
};

const ptaEditorDiagnostic = (document: Document): string =>
    [
        `editor=${document.querySelectorAll('[data-e2e="code-editor-input"]').length}`,
        `compilerControl=${document.querySelectorAll('.compiler-select__control, .select__control, [role="combobox"]').length}`,
        `options=${
            collectPtaLanguages(document)
                .map((option) => option.label.slice(0, 40))
                .join('|') || 'none'
        }`,
    ].join(', ');

const findPtaSubmitButton = (document: Document): HTMLElement | null =>
    document.querySelector<HTMLElement>(
        'button[data-e2e="problem-set-bottom-submit-btn"]',
    ) ??
    Array.from(document.querySelectorAll<HTMLElement>('button')).find(
        (button) =>
            /^(提交本题作答|提交|保存|submit(?: for this problem)?|save)$/i.test(
                button.textContent?.trim() ?? '',
            ),
    ) ??
    findSubmitButton(document);

const ptaButtonDisabled = (button: HTMLElement): boolean =>
    button.hasAttribute('disabled') ||
    button.getAttribute('aria-disabled') === 'true';

const ptaProblemMatches = (
    location: Location,
    request: SubmissionRequest,
): boolean => {
    const url = new URL(location.href);
    const id =
        url.pathname.match(/\/problems\/(\d+)/)?.[1] ??
        url.searchParams.get('problemSetProblemId');
    return !id || id === request.problem.id;
};

const ptaProblemUnavailable = (document: Document): boolean =>
    PTA_PROBLEM_UNAVAILABLE.test(
        document.body?.innerText ||
            document.body?.textContent ||
            document.documentElement?.textContent ||
            '',
    );

export const findPtaReceipt = (
    request: SubmissionRequest,
    document: Document,
    location: Location,
): SubmissionReceipt | null => {
    const direct = location.pathname.match(
        /^\/problem-sets\/[^/]+\/exam\/submissions\/([A-Za-z0-9_-]+)/,
    )?.[1];
    const linked = Array.from(
        document.querySelectorAll<HTMLAnchorElement>(
            'a[href*="/exam/submissions/"]',
        ),
    )
        .map(
            (link) =>
                (link.getAttribute('href') ?? '').match(
                    /\/exam\/submissions\/([A-Za-z0-9_-]+)/,
                )?.[1],
        )
        .find(Boolean);
    const element = document.querySelector<HTMLElement>(
        '[data-submission-id], [data-submission]',
    );
    const submissionId =
        direct ??
        linked ??
        element?.dataset.submissionId ??
        element?.dataset.submission;
    if (!submissionId) return null;
    return {
        jobId: request.jobId,
        submissionId,
        detailUrl: `https://pintia.cn/problem-sets/${request.problem.contestId}/exam/submissions/${submissionId}`,
    };
};

type PtaResourceEntry = Pick<PerformanceResourceTiming, 'name'>;

/** Locate the request made by PTA's own submission-detail page.  The public
 * detail URL contains the problem-set id, while this API requires a separate
 * exam id, so deriving it from the page's real requests avoids guessing. */
export const findPtaSubmissionApiUrl = (
    receipt: SubmissionReceipt,
    entries: readonly PtaResourceEntry[] = typeof performance === 'undefined'
        ? []
        : (performance.getEntriesByType(
              'resource',
          ) as PerformanceResourceTiming[]),
): string | undefined => {
    const escapedId = receipt.submissionId.replace(
        /[.*+?^${}()|[\]\\]/g,
        '\\$&',
    );
    const exact = new RegExp(
        `/api/exams/[^/]+/submissions/${escapedId}(?:[/?#]|$)`,
    );
    const exactEntry = entries.find((entry) => exact.test(entry.name));
    if (exactEntry) return exactEntry.name;

    for (const entry of entries) {
        try {
            const url = new URL(entry.name);
            const examId = url.pathname.match(/^\/api\/exams\/([^/]+)/)?.[1];
            if (examId) {
                return `${url.origin}/api/exams/${encodeURIComponent(examId)}/submissions/${encodeURIComponent(receipt.submissionId)}`;
            }
        } catch {
            // Ignore non-URL resource timing entries.
        }
    }
    return undefined;
};

type PtaSubmissionPayload = {
    data?: PtaSubmissionPayload;
    queued?: unknown;
    submission?: PtaSubmission;
} & PtaSubmission;

type PtaSubmission = {
    id?: unknown;
    status?: unknown;
    time?: unknown;
    memory?: unknown;
    score?: unknown;
    judgeResponseContents?: Array<{
        programmingJudgeResponseContent?: {
            testcaseJudgeResults?: Record<string, unknown>;
        };
    }>;
};

const finiteNumber = (value: unknown): number | undefined => {
    if (value === null || value === undefined || value === '') return undefined;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : undefined;
};

/** Parse only the exact submission requested. PTA reports time in seconds and
 * memory in bytes; keeping those units explicit prevents the bogus 55000 ms
 * values previously scraped from unrelated page text. */
export const parsePtaSubmissionPayload = (
    payload: unknown,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    if (!payload || typeof payload !== 'object') return null;
    const envelope = payload as PtaSubmissionPayload;
    const root =
        envelope.data && typeof envelope.data === 'object'
            ? envelope.data
            : envelope;
    const submission =
        root.submission && typeof root.submission === 'object'
            ? root.submission
            : root;
    const responseId = submission.id;
    const exactId = String(responseId ?? '') === receipt.submissionId;
    // PTA snowflake ids exceed Number.MAX_SAFE_INTEGER. Some API deployments
    // serialize them as JSON numbers, which are rounded before this code sees
    // them. The request URL is already bound to the exact receipt, so accept
    // only the equivalent numeric value in that legacy representation.
    const roundedNumericId =
        typeof responseId === 'number' &&
        Number(receipt.submissionId) === responseId;
    if (!exactId && !roundedNumericId) return null;

    const verdict = String(
        submission.status ?? (root.queued ? 'PENDING' : ''),
    ).trim();
    if (!verdict) return null;
    const testcases =
        submission.judgeResponseContents?.[0]?.programmingJudgeResponseContent
            ?.testcaseJudgeResults;
    const testcaseValues = Object.values(testcases ?? {}).filter(
        (value): value is Record<string, unknown> =>
            Boolean(value && typeof value === 'object'),
    );
    const maximum = (field: 'time' | 'memory'): number | undefined => {
        const values = testcaseValues
            .map((testcase) => finiteNumber(testcase[field]))
            .filter((value): value is number => value !== undefined);
        return values.length > 0 ? Math.max(...values) : undefined;
    };
    const state = normalizeVerdict(verdict);
    const seconds = finiteNumber(submission.time) ?? maximum('time');
    const memory = finiteNumber(submission.memory) ?? maximum('memory');
    const score = finiteNumber(submission.score);
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict,
        // PTA reports grouped/subtask testcase objects; their count is not a
        // meaningful Codeforces-style current test number.
        testNumber: undefined,
        timeMs:
            state === 'judging' || seconds === undefined
                ? undefined
                : Math.round(seconds * 1000),
        memoryBytes: state === 'judging' ? undefined : memory,
        score: state === 'judging' ? undefined : score,
        detailUrl: receipt.detailUrl,
    };
};

export const parsePtaStatusDocument = (
    document: Document,
    receipt: SubmissionReceipt,
    exactDetailPage = false,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const structuredRoot =
        document.querySelector<HTMLElement>(
            `[data-submission-id="${receipt.submissionId}"], [data-submission="${receipt.submissionId}"]`,
        ) ??
        document.querySelector<HTMLElement>('[data-status], .judge-result');
    const root = structuredRoot ?? (exactDetailPage ? document.body : null);
    const text = root?.textContent?.trim() ?? '';
    const verdict =
        root?.getAttribute('data-status') ??
        text.match(
            /(Accepted|答案正确|部分正确|Wrong Answer|答案错误|格式错误|Compilation Error|编译错误|Time Limit Exceeded|运行超时|Memory Limit Exceeded|内存超限|Runtime Error|运行时错误|多种错误|非零返回|段错误|浮点错误|输出超限|内部错误|已被覆盖|Pending|Judging|Running|Waiting|正在评测|评测中|等待评测)/i,
        )?.[1] ??
        '';
    if (!verdict) return null;
    const allText = root?.textContent ?? document.body?.textContent ?? '';
    const testNumber = allText.match(/(?:test|case|测试点)\s*#?\s*(\d+)/i)?.[1];
    const state = /答案正确|accepted/i.test(verdict)
        ? 'accepted'
        : /pending|judging|running|waiting|正在评测|评测中|等待评测/i.test(
                verdict,
            )
          ? 'judging'
          : normalizeVerdict(verdict);
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict,
        testNumber: testNumber ? Number(testNumber) : undefined,
        timeMs: structuredRoot ? parseMilliseconds(allText) : undefined,
        memoryBytes: structuredRoot ? parseBytes(allText) : undefined,
        detailUrl: receipt.detailUrl,
    };
};
