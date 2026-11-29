import {
    normalizeVerdict,
    selectLanguageOption,
    type LanguageOption,
    type SubmissionEvent,
    type SubmissionRequest,
} from '@cph/protocol';
import {
    findSubmitButton,
    fetchStatusPage,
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

export class SpojAdapter implements OjAdapter {
    public readonly id = 'spoj' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return (
            url.hostname === 'spoj.com' || url.hostname.endsWith('.spoj.com')
        );
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        const url = new URL(request.problem.url);
        if (/\/(?:problems|submit)\//i.test(url.pathname)) {
            url.pathname = url.pathname.replace(
                /\/problems\/[^/]+\/?$/i,
                `/submit/${request.problem.id}/`,
            );
            url.search = '';
            url.hash = '';
            return url.href;
        }
        return `${url.origin}/submit/${encodeURIComponent(request.problem.id)}/`;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const select = context.document.querySelector<HTMLSelectElement>(
            'select[name="lang"]',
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
        const problem = context.document.querySelector<HTMLInputElement>(
            'input[name="problemcode"]',
        );
        const source = context.document.querySelector<HTMLTextAreaElement>(
            'textarea[name="file"], textarea[name="source"]',
        );
        const languageSelect =
            context.document.querySelector<HTMLSelectElement>(
                'select[name="lang"]',
            );
        const form = (problem?.closest('form') ??
            source?.closest('form')) as HTMLFormElement | null;
        if (!form || !problem || !source || !languageSelect) {
            throw new Error('adapter_outdated: 没有找到 SPOJ 官方提交表单。');
        }
        const language = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!language) {
            throw new Error('language_unavailable: SPOJ 当前不支持此语言。');
        }
        setNativeValue(problem, request.problem.id);
        setNativeValue(languageSelect, language.value);
        setNativeValue(source, request.sourceCode);
        const submit = findSubmitButton(form);
        if (!submit) {
            throw new Error('adapter_outdated: 没有找到 SPOJ 提交按钮。');
        }
        await context.assertCanCommit?.();
        if (form.requestSubmit) {
            form.requestSubmit(submit as HTMLButtonElement);
        } else {
            submit.click();
        }
        return null;
    }

    public findReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
    ): SubmissionReceipt | null {
        const value = context.document.querySelector<HTMLInputElement>(
            'input#newSubmissionId, input[name="newSubmissionId"]',
        )?.value;
        const id = value?.trim();
        if (!id || !/^\d+$/.test(id)) return null;
        return {
            jobId: request.jobId,
            submissionId: id,
            detailUrl: context.location.href,
        };
    }

    public async *observe(
        receipt: SubmissionReceipt,
        context: SubmitContext,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 600; attempt += 1) {
            let event = parseSpojStatusDocument(context.document, receipt);
            if (!event || event.state === 'judging') {
                try {
                    const response = await fetchStatusPage(receipt.detailUrl, {
                        credentials: 'include',
                        cache: 'no-store',
                    });
                    if (response.ok) {
                        const parsed = new DOMParser().parseFromString(
                            await response.text(),
                            'text/html',
                        );
                        event =
                            parseSpojStatusDocument(parsed, receipt) ?? event;
                    }
                } catch {
                    // The live page DOM above remains a safe fallback.
                }
            }
            if (event) {
                const signature = JSON.stringify(event);
                if (signature !== previous) {
                    previous = signature;
                    yield event;
                }
                if (event.state !== 'judging') return;
            }
            await wait(1500);
        }
        throw new Error('verdict_timeout');
    }
}

export const findSpojStatusRow = (
    document: Document,
    submissionId: string,
): HTMLTableRowElement | null => {
    for (const row of Array.from(
        document.querySelectorAll<HTMLTableRowElement>('tr'),
    )) {
        if (
            row.id === `solution-${submissionId}` ||
            row.dataset.submissionId === submissionId
        ) {
            return row;
        }
        const links = Array.from(row.querySelectorAll<HTMLAnchorElement>('a'));
        if (
            links.some((link) => {
                const href = link.getAttribute('href') ?? '';
                return (
                    new RegExp(`/files/src/${submissionId}(?:/|$)`).test(
                        href,
                    ) || new RegExp(`/status/${submissionId}(?:/|$)`).test(href)
                );
            })
        ) {
            return row;
        }
        const firstCell = row.querySelector('td')?.textContent?.trim();
        if (firstCell === submissionId) return row;
    }
    return null;
};

export const parseSpojStatusDocument = (
    document: Document,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const row = findSpojStatusRow(document, receipt.submissionId);
    if (!row) return null;
    const table = row.closest('table');
    const headerRow = table?.querySelector<HTMLTableRowElement>(
        'thead tr:last-child',
    );
    const headers = Array.from(headerRow?.children ?? []).map((cell) =>
        (cell.textContent ?? '').trim().toLowerCase(),
    );
    const cells = Array.from(row.children) as HTMLElement[];
    const cell = (pattern: RegExp): HTMLElement | undefined => {
        const index = headers.findIndex((header) => pattern.test(header));
        return index >= 0 ? cells[index] : undefined;
    };
    const statusCell =
        cell(/result|status|wynik|resultado/) ??
        row.querySelector<HTMLElement>('.statusres, [data-status]') ??
        undefined;
    const verdict =
        statusCell?.getAttribute('data-status')?.trim() ||
        statusCell?.textContent?.trim() ||
        '';
    if (!verdict) return null;
    const state = normalizeVerdict(verdict);
    const timeText = cell(/^time$|czas|tempo/)?.textContent?.trim() ?? '';
    const memoryText =
        cell(/^mem(?:ory)?$|pami|mem[oó]ria/)?.textContent?.trim() ?? '';
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict,
        timeMs: state === 'judging' ? undefined : parseSpojTime(timeText),
        memoryBytes:
            state === 'judging' ? undefined : parseSpojMemory(memoryText),
        detailUrl: receipt.detailUrl,
    };
};

export const parseSpojTime = (value: string): number | undefined => {
    const labeled = parseMilliseconds(value);
    if (labeled !== undefined) return labeled;
    const seconds = Number(value.trim());
    return Number.isFinite(seconds) && seconds >= 0
        ? Math.round(seconds * 1000)
        : undefined;
};

export const parseSpojMemory = (value: string): number | undefined => {
    const match = value
        .replace(/,/g, '')
        .match(/([\d.]+)\s*(B|K|KB|KIB|M|MB|MIB|G|GB|GIB)/i);
    if (!match) return undefined;
    const amount = Number(match[1]);
    if (!Number.isFinite(amount) || amount < 0) return undefined;
    const unit = match[2].toUpperCase();
    if (unit === 'B') return Math.round(amount);
    if (unit.startsWith('K')) return Math.round(amount * 1024);
    if (unit.startsWith('M')) return Math.round(amount * 1024 * 1024);
    return Math.round(amount * 1024 * 1024 * 1024);
};
