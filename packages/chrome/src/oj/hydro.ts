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

export class HydroAdapter implements OjAdapter {
    public readonly id = 'hydro' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return url.hostname === 'hydro.ac';
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        const source = new URL(request.problem.url);
        const domain = source.pathname.match(/^\/d\/([^/]+)\/p\//i)?.[1];
        const prefix = domain ? `/d/${domain}` : '';
        return new URL(
            `${prefix}/p/${encodeURIComponent(request.problem.id)}/submit`,
            source.origin,
        ).href;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const select = context.document.querySelector<HTMLSelectElement>(
            'form select[name="lang"], select[name="lang"]',
        );
        const options = select ? selectOptions(select) : [];
        this.languageCache = updateLanguageCache(this.languageCache, options);
        return this.languageCache.options;
    }

    public selectLanguage = selectLanguageOption;

    public async submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        const form = hydroSubmitForm(context.document);
        if (!form) {
            throw new Error(
                'adapter_outdated: 没有找到 Hydro 官方提交表单（阶段=表单）。',
            );
        }
        const languageSelect = form.querySelector<HTMLSelectElement>(
            'select[name="lang"]',
        );
        const source = form.querySelector<HTMLTextAreaElement>(
            'textarea[name="code"]',
        );
        if (!languageSelect || !source) {
            throw new Error(
                'adapter_outdated: 没有找到 Hydro 的语言或源码区域（阶段=表单）。',
            );
        }
        const language = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!language) {
            throw new Error('language_unavailable: Hydro 当前不支持这种语言。');
        }
        setNativeValue(languageSelect, language.value);
        setNativeValue(source, request.sourceCode);
        const submit = findSubmitButton(form);
        if (!submit) {
            throw new Error(
                'adapter_outdated: 没有找到 Hydro 提交按钮（阶段=提交）。',
            );
        }
        await context.assertCanCommit?.();
        submit.click();
        return null;
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        const id = context.location.pathname.match(
            /\/record\/([0-9a-f]{24})\/?$/i,
        )?.[1];
        return id
            ? {
                  jobId: request.jobId,
                  submissionId: id,
                  detailUrl: `${context.location.origin}${context.location.pathname}`,
              }
            : null;
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        // Hydro responds to a successful POST with an exact /record/:rid
        // redirect. A navigated content script can recover that RID without
        // reading a list row or guessing the newest submission.
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const receipt = this.findReceipt(request, context);
            if (receipt) return receipt;
            await wait(250);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
        _context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 600; attempt += 1) {
            const response = await fetchStatusPage(receipt.detailUrl, {
                credentials: 'include',
                cache: 'no-store',
                headers: { 'X-Requested-With': 'XMLHttpRequest' },
            });
            if (response.status === 401 || response.status === 403) {
                throw new Error(
                    `submit_failed: Hydro 状态接口拒绝访问（状态码 ${response.status}）。`,
                );
            }
            if (response.ok) {
                const parsed = new DOMParser().parseFromString(
                    await response.text(),
                    'text/html',
                );
                const event = parseHydroStatusDocument(parsed, receipt);
                if (event) {
                    const signature = JSON.stringify(event);
                    if (signature !== previous) {
                        previous = signature;
                        yield event;
                    }
                    if (event.state !== 'judging') return;
                }
            }
            await wait(750);
        }
        throw new Error('verdict_timeout');
    }
}

const hydroSubmitForm = (document: Document): HTMLFormElement | null =>
    Array.from(document.querySelectorAll<HTMLFormElement>('form')).find(
        (form) =>
            Boolean(form.querySelector('select[name="lang"]')) &&
            Boolean(form.querySelector('textarea[name="code"]')),
    ) ?? null;

const summaryValue = (document: Document, label: RegExp): string => {
    for (const term of document.querySelectorAll<HTMLElement>('#summary dt')) {
        if (!label.test(term.textContent?.trim() ?? '')) continue;
        return term.nextElementSibling?.textContent?.trim() ?? '';
    }
    return '';
};

export const parseHydroStatusDocument = (
    document: Document,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const root = document.querySelector<HTMLElement>('#status[data-status]');
    const verdict = root
        ?.querySelector<HTMLElement>('.section__title .record-status--text')
        ?.textContent?.trim();
    if (!root || !verdict) return null;
    const normalized = normalizeVerdict(verdict);
    const judging = normalized === 'judging';
    const scoreText =
        root.querySelector<HTMLElement>('.section__title [style*="color"]')
            ?.textContent ?? summaryValue(document, /score|分数|得分/i);
    const score = Number(scoreText.trim());
    const times = Array.from(
        document.querySelectorAll<HTMLElement>(
            '#status td.col--time, #summary dd',
        ),
    )
        .map((node) => parseMilliseconds(node.textContent ?? ''))
        .filter((value): value is number => value !== undefined);
    const memories = Array.from(
        document.querySelectorAll<HTMLElement>(
            '#status td.col--memory, #summary dd',
        ),
    )
        .map((node) => parseBytes(node.textContent ?? ''))
        .filter((value): value is number => value !== undefined);
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state: judging
            ? 'judging'
            : normalized === 'accepted'
              ? 'accepted'
              : 'rejected',
        submissionId: receipt.submissionId,
        verdict,
        score: !judging && Number.isFinite(score) ? score : undefined,
        timeMs: !judging && times.length ? Math.max(...times) : undefined,
        memoryBytes:
            !judging && memories.length ? Math.max(...memories) : undefined,
        detailUrl: receipt.detailUrl,
    };
};
