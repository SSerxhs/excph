import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageId,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import { parseBytes, parseMilliseconds, wait } from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

export class LibreOjAdapter implements OjAdapter {
    public readonly id = 'libreoj' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'loj.ac' ||
            url.hostname.endsWith('.loj.ac') ||
            url.hostname === 'libreoj.com' ||
            url.hostname === 'www.libreoj.com'
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        return new URL(`/p/${request.problem.id}`, request.problem.url).href;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        let options: LanguageOption[] = [];
        // The Monaco editor appears before Semantic UI finishes mounting the
        // sidebar dropdown. Reading immediately therefore produced an empty
        // list and incorrectly reported that LOJ did not support C++.
        for (let attempt = 0; attempt < 50; attempt += 1) {
            options = collectLibreOjLanguages(context.document);
            if (options.length > 0) break;
            if (attempt % 10 === 0) {
                revealLibreOjLanguageMenu(context.document);
            }
            await wait(100);
        }
        this.languageCache = updateLanguageCache(this.languageCache, options);
        return this.languageCache.options;
    }

    public selectLanguage = selectLanguageOption;

    public async submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        await openLibreOjSubmitView(context.document);
        const languages = await this.loadLanguages(context);
        if (languages.length === 0) {
            throw new Error(
                'adapter_outdated: LOJ 语言菜单在等待后仍未加载，请刷新题目页后重试。',
            );
        }
        const selected = this.selectLanguage(
            request.language,
            languages,
            request.languagePreferences,
        );
        if (!selected) {
            throw new Error('language_unavailable: LOJ 当前不支持这种语言。');
        }
        if (!clickLibreOjDropdownValue(context.document, selected.value)) {
            throw new Error(
                'adapter_outdated: 没有找到 LOJ 语言选项（阶段=选择语言）。',
            );
        }
        await wait(100);
        chooseLibreOjPreferredOptions(context.document, request.language);
        const editor = await sendPageCommand(request.jobId, 'write');
        if (!editor?.ok) {
            throw new Error(
                `adapter_outdated: 无法写入 LOJ 源码编辑器（${String(editor?.error ?? '未知原因')}）。`,
            );
        }
        await sendPageCommand(request.jobId, 'clear');
        const submit = context.document.querySelector<HTMLElement>(
            'button[class*="_submitButton_"], button.ui.primary.fluid',
        );
        if (!submit) {
            throw new Error(
                'adapter_outdated: 没有找到 LOJ 提交按钮（阶段=提交）。',
            );
        }
        await context.assertCanCommit?.();
        submit.click();
        for (let attempt = 0; attempt < 30; attempt += 1) {
            const receipt = await capturedReceipt(request, context.location);
            if (receipt) return receipt;
            await wait(100);
        }
        return null;
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        const id = context.location.pathname.match(/^\/s\/(\d+)\/?$/)?.[1];
        return id
            ? {
                  jobId: request.jobId,
                  submissionId: id,
                  detailUrl: `${context.location.origin}/s/${id}`,
              }
            : null;
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        for (let attempt = 0; attempt < 12; attempt += 1) {
            const receipt =
                this.findReceipt(request, context) ??
                (await capturedReceipt(request, context.location));
            if (receipt) return receipt;
            await wait(250);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 600; attempt += 1) {
            const captured = await readCapturedResult(receipt.jobId);
            const event =
                parseLibreOjCapture(captured, receipt) ??
                parseLibreOjStatusDocument(context.document, receipt);
            if (event) {
                const signature = JSON.stringify(event);
                if (signature !== previous) {
                    previous = signature;
                    yield event;
                }
                if (event.state !== 'judging') return;
            }
            await wait(500);
        }
        throw new Error('verdict_timeout');
    }
}

const visibleText = (element: Element): string =>
    element.textContent?.replace(/\s+/g, ' ').trim() ?? '';

const openLibreOjSubmitView = async (document: Document): Promise<void> => {
    if (document.querySelector('.monaco-editor')) return;
    for (let attempt = 0; attempt < 40; attempt += 1) {
        const trigger = Array.from(
            document.querySelectorAll<HTMLElement>('.ui.menu .item, button'),
        ).find(
            (element) =>
                /^(提交|submit)$/i.test(visibleText(element)) &&
                !element.closest('[class*="_submitView_"]'),
        );
        if (trigger) {
            trigger.click();
            break;
        }
        await wait(250);
    }
    for (let attempt = 0; attempt < 40; attempt += 1) {
        if (document.querySelector('.monaco-editor')) return;
        await wait(100);
    }
    throw new Error(
        'adapter_outdated: LOJ 提交编辑器没有打开（阶段=打开编辑器）。',
    );
};

export const collectLibreOjLanguages = (
    document: Document,
): LanguageOption[] => {
    const result = new Map<string, LanguageOption>();
    for (const item of document.querySelectorAll<HTMLElement>(
        '.ui.dropdown .menu .item, [role="option"], select option[value]',
    )) {
        const label = visibleText(item);
        const value = libreOjPrimaryLanguageValue(item, label);
        if (value) {
            result.set(value, { value, label: label || value });
        }
    }
    return [...result.values()];
};

const libreOjPrimaryLanguageValue = (
    item: HTMLElement,
    label = visibleText(item),
): LanguageId | undefined => {
    const explicit = (item.dataset.value ?? item.getAttribute('value') ?? '')
        .trim()
        .toLowerCase();
    switch (explicit) {
        case 'cpp':
        case 'python':
        case 'rust':
        case 'c':
        case 'java':
            return explicit;
    }
    const normalized = label.replace(/\s+/g, '').toLowerCase();
    if (/^(?:c\+\+|cpp)$/.test(normalized)) return 'cpp';
    if (/^python(?:3)?$/.test(normalized)) return 'python';
    if (/^rust$/.test(normalized)) return 'rust';
    if (/^c$/.test(normalized)) return 'c';
    if (/^java$/.test(normalized)) return 'java';
    return undefined;
};

const clickLibreOjDropdownValue = (
    document: Document,
    value: string,
): boolean => {
    const item = Array.from(
        document.querySelectorAll<HTMLElement>(
            '.ui.dropdown .menu .item, [role="option"], select option[value]',
        ),
    ).find((candidate) => {
        const explicit = (
            candidate.dataset.value ??
            candidate.getAttribute('value') ??
            ''
        ).trim();
        if (explicit === value) return true;
        const label = visibleText(candidate);
        if (libreOjPrimaryLanguageValue(candidate, label) === value)
            return true;
        return (
            label.replace(/\s+/g, '').toLowerCase() ===
            value.replace(/\s+/g, '').toLowerCase()
        );
    });
    if (!item) return false;
    if (item.tagName === 'OPTION') {
        const select = item.closest('select');
        if (!select) return false;
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
        item.click();
    }
    return true;
};

const revealLibreOjLanguageMenu = (document: Document): void => {
    for (const dropdown of document.querySelectorAll<HTMLElement>(
        '.ui.dropdown, [role="listbox"]',
    )) {
        const current = visibleText(
            dropdown.querySelector('.text') ?? dropdown,
        );
        const label = visibleText(dropdown.previousElementSibling ?? dropdown);
        if (
            /^(?:C\+\+|Python(?:\s*3)?|Rust|C|Java)$/i.test(current) ||
            /(?:code\s*language|代码语言|编程语言)/i.test(label) ||
            dropdown.querySelector(
                '[data-value="cpp"], [data-value="python"], [data-value="rust"], [data-value="c"], [data-value="java"]',
            )
        ) {
            dropdown.click();
        }
    }
};

const chooseLibreOjPreferredOptions = (
    document: Document,
    language: SubmissionRequest['language'],
): void => {
    if (language === 'cpp') clickLibreOjDropdownValue(document, 'g++');
    const candidates =
        language === 'cpp'
            ? ['gnu++23', 'c++23', 'gnu++20', 'c++20', 'gnu++17', 'c++17']
            : language === 'python'
              ? ['3.10', '3.9']
              : language === 'rust'
                ? ['2024', '2021']
                : [];
    for (const value of candidates) {
        if (clickLibreOjDropdownValue(document, value)) break;
    }
};

const sendPageCommand = async (
    jobId: string,
    action: 'write' | 'clear' | 'read',
): Promise<Record<string, unknown> | undefined> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        return action === 'write' ? { ok: true } : undefined;
    }
    const type =
        action === 'write'
            ? 'cph-oj-write-editor'
            : action === 'clear'
              ? 'cph-oj-capture-clear'
              : 'cph-oj-capture-read';
    return chrome.runtime.sendMessage({ type, jobId }).catch(() => undefined);
};

const capturedReceipt = async (
    request: SubmissionRequest,
    location: Location,
): Promise<SubmissionReceipt | null> => {
    const captured = await sendPageCommand(request.jobId, 'read');
    const id = String(
        (captured?.receipt as { submissionId?: string } | undefined)
            ?.submissionId ?? '',
    );
    return /^\d+$/.test(id)
        ? {
              jobId: request.jobId,
              submissionId: id,
              detailUrl: `${location.origin}/s/${id}`,
          }
        : null;
};

const readCapturedResult = async (
    jobId: string,
): Promise<Record<string, unknown> | undefined> =>
    sendPageCommand(jobId, 'read');

export const parseLibreOjCapture = (
    capture: Record<string, unknown> | undefined,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const result = (
        capture?.results as Record<string, Record<string, unknown>> | undefined
    )?.[receipt.submissionId];
    const meta = result?.meta as Record<string, unknown> | undefined;
    if (!meta) return null;
    const progress = result?.progress as Record<string, unknown> | undefined;
    const verdict = String(meta.status ?? progress?.progressType ?? 'Pending');
    const terminal =
        progress?.progressType === 'Finished' ||
        normalizeVerdict(String(meta.status ?? '')) !== 'judging';
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state: terminal
            ? normalizeVerdict(verdict) === 'accepted'
                ? 'accepted'
                : 'rejected'
            : 'judging',
        submissionId: receipt.submissionId,
        verdict,
        score:
            terminal && Number.isFinite(Number(meta.score))
                ? Number(meta.score)
                : undefined,
        timeMs:
            terminal && Number.isFinite(Number(meta.timeUsed))
                ? Number(meta.timeUsed)
                : undefined,
        memoryBytes:
            terminal && Number.isFinite(Number(meta.memoryUsed))
                ? Number(meta.memoryUsed) * 1024
                : undefined,
        detailUrl: receipt.detailUrl,
    };
};

export const parseLibreOjStatusDocument = (
    document: Document,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const status = visibleText(
        document.querySelector(
            'td[class*="_columnStatus_"], [class*="_extraRowsColumnStatus_"]',
        ) ?? document.createElement('span'),
    );
    if (!status) return null;
    const normalized = normalizeVerdict(status);
    const judging = normalized === 'judging';
    const scoreText = visibleText(
        document.querySelector('td[class*="_columnScore_"]') ??
            document.createElement('span'),
    );
    const timeText = visibleText(
        document.querySelector('td[class*="_columnTime_"]') ??
            document.createElement('span'),
    );
    const memoryText = visibleText(
        document.querySelector('td[class*="_columnMemory_"]') ??
            document.createElement('span'),
    );
    const scoreMatch = scoreText.match(/[\d.]+/)?.[0];
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state: judging
            ? 'judging'
            : normalized === 'accepted'
              ? 'accepted'
              : 'rejected',
        submissionId: receipt.submissionId,
        verdict: status,
        score:
            !judging && scoreMatch !== undefined
                ? Number(scoreMatch)
                : undefined,
        timeMs: judging ? undefined : parseMilliseconds(timeText),
        memoryBytes: judging ? undefined : parseBytes(memoryText),
        detailUrl: receipt.detailUrl,
    };
};
