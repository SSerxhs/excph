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
    selectOptions,
    setNativeValue,
    wait,
} from './dom';
import {
    updateLanguageCache,
    type LanguageCacheEntry,
    type OjAdapter,
    type AdapterPageFailure,
    type SubmissionReceipt,
    type SubmitContext,
} from './types';

export class HduAdapter implements OjAdapter {
    public readonly id = 'hdu' as const;
    private languageCache?: LanguageCacheEntry;

    public matches(url: URL): boolean {
        return url.hostname === 'acm.hdu.edu.cn';
    }

    public resolveSubmitUrl(request: SubmissionRequest): string {
        const problem = new URL(request.problem.url);
        const contestArea = problem.pathname.match(
            /^\/(contests|diy|vip)\/contest_showproblem\.php$/i,
        )?.[1];
        const path = contestArea
            ? `/${contestArea}/contest_submit.php`
            : '/submit.php';
        const result = new URL(path, problem.origin);
        if (request.problem.contestId)
            result.searchParams.set('cid', request.problem.contestId);
        result.searchParams.set('pid', request.problem.id);
        return result.href;
    }

    public async loadLanguages(
        context: SubmitContext,
    ): Promise<LanguageOption[]> {
        const options = collectHduLanguages(context.document);
        this.languageCache = updateLanguageCache(this.languageCache, options);
        return this.languageCache.options;
    }

    public selectLanguage = selectLanguageOption;

    public async preflight(
        request: Pick<SubmissionRequest, 'sourceCode'>,
    ): Promise<AdapterPageFailure | null> {
        return validateHduSourceLength(request.sourceCode);
    }

    public async submit(
        request: SubmissionRequest,
        context: SubmitContext,
    ): Promise<SubmissionReceipt | null> {
        const lengthFailure = validateHduSourceLength(request.sourceCode);
        if (lengthFailure) {
            throw new Error(`${lengthFailure.code}: ${lengthFailure.message}`);
        }
        const form = findHduSubmitForm(context.document);
        if (!form) {
            throw new Error(
                'adapter_outdated: HDU 提交表单未找到（stage=form）；若页面加载不完整，请将 acm.hdu.edu.cn 设为直连后刷新。',
            );
        }
        const languageSelect = form.querySelector<HTMLSelectElement>(
            'select[name="language"], select[id="language"]',
        );
        const source = form.querySelector<HTMLTextAreaElement>(
            'textarea[name="usercode"], textarea[name="source"], textarea[name="code"]',
        );
        const selected = this.selectLanguage(
            request.language,
            await this.loadLanguages(context),
            request.languagePreferences,
        );
        if (!languageSelect || !source) {
            throw new Error(
                'adapter_outdated: HDU 语言或源码控件未找到（stage=editor）',
            );
        }
        if (!selected) {
            throw new Error('language_unavailable: HDU 当前不支持这种语言。');
        }
        const problem = form.querySelector<HTMLInputElement>(
            'input[name="problemid"], input[name="pid"]',
        );
        if (problem) setNativeValue(problem, request.problem.id);
        setNativeValue(languageSelect, selected.value);
        setNativeValue(source, request.sourceCode);
        const submit = findSubmitButton(form);
        if (!submit) {
            throw new Error(
                'adapter_outdated: HDU 提交按钮未找到（stage=submit）',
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
        const id =
            new URL(context.location.href).searchParams.get('rid') ??
            context.location.pathname.match(
                /\/(?:submission|solution)\/(\d+)/i,
            )?.[1];
        return id && /^\d+$/.test(id)
            ? hduReceipt(request, id, context.location.origin)
            : null;
    }

    public async recoverReceipt(
        request: SubmissionRequest,
        context: SubmitContext,
        attemptedAt: string,
    ): Promise<SubmissionReceipt | null> {
        const username = extractHduUsername(context.document, context.location);
        const origin = context.location.origin;
        for (let attempt = 0; attempt < 30; attempt += 1) {
            const receipt = await recoverHduReceiptOnce(
                request,
                origin,
                username,
                attemptedAt,
            );
            if (receipt) return receipt;
            await wait(500);
        }
        return null;
    }

    public async *observe(
        receipt: SubmissionReceipt,
    ): AsyncIterable<Omit<SubmissionEvent, 'sequence' | 'timestamp'>> {
        let previous = '';
        for (let attempt = 0; attempt < 300; attempt += 1) {
            let response: Response;
            try {
                response = await fetchStatusPage(receipt.detailUrl, {
                    credentials: 'include',
                    cache: 'no-store',
                });
            } catch {
                throw new Error(
                    'domestic_oj_network_unreachable: 无法读取 HDU 评测状态，请检查网络并将 acm.hdu.edu.cn 设为直连。',
                );
            }
            if (!response.ok) throw new Error(`status_http_${response.status}`);
            const document = new DOMParser().parseFromString(
                await response.text(),
                'text/html',
            );
            const event = parseHduStatusDocument(document, receipt);
            if (event) {
                const signature = JSON.stringify(event);
                if (signature !== previous) {
                    previous = signature;
                    yield event;
                }
                if (event.state !== 'judging') return;
            }
            await wait(1000);
        }
        throw new Error('verdict_timeout');
    }
}

const findHduSubmitForm = (document: Document): HTMLFormElement | null =>
    Array.from(document.querySelectorAll<HTMLFormElement>('form')).find(
        (form) =>
            /(?:^|\/)\w*submit\.php(?:\?|$)/i.test(
                form.getAttribute('action') ?? '',
            ) &&
            Boolean(
                form.querySelector(
                    'select[name="language"], textarea[name="usercode"]',
                ),
            ),
    ) ?? null;

export const collectHduLanguages = (document: Document): LanguageOption[] => {
    const form = findHduSubmitForm(document);
    const select = form?.querySelector<HTMLSelectElement>(
        'select[name="language"], select[id="language"]',
    );
    return select ? selectOptions(select) : [];
};

export const extractHduUsername = (
    document: Document,
    location?: Location,
): string | null => {
    const queryUser = location
        ? new URL(location.href).searchParams.get('user')
        : null;
    if (queryUser) return queryUser;
    const anchor = Array.from(
        document.querySelectorAll<HTMLAnchorElement>(
            'a[href*="userstatus.php?user="]',
        ),
    ).find((candidate) => !candidate.closest('#fixed_table'));
    const value = anchor
        ? new URL(
              anchor.href,
              location?.href ?? 'https://acm.hdu.edu.cn/',
          ).searchParams.get('user')
        : null;
    return value ? decodeURIComponent(value) : null;
};

type HduStatusCandidate = {
    submissionId: string;
    submittedAt?: number;
    problemId: string;
    codeLength?: number;
    language: string;
    username: string;
};

export const collectHduStatusCandidates = (
    document: Document,
): HduStatusCandidate[] =>
    Array.from(document.querySelectorAll<HTMLTableRowElement>('tr')).flatMap(
        (row) => {
            const cells = Array.from(
                row.querySelectorAll<HTMLElement>(':scope > td'),
            );
            const submissionId = cells[0]?.textContent?.trim() ?? '';
            if (!/^\d+$/.test(submissionId) || cells.length < 9) return [];
            return [
                {
                    submissionId,
                    submittedAt: parseHduTimestamp(
                        cells[1]?.textContent?.trim() ?? '',
                    ),
                    problemId: cells[3]?.textContent?.trim() ?? '',
                    codeLength: Number(
                        cells[6]?.textContent?.match(/\d+/)?.[0],
                    ),
                    language: cells[7]?.textContent?.trim() ?? '',
                    username: cells[8]?.textContent?.trim() ?? '',
                },
            ];
        },
    );

export const recoverHduReceiptOnce = async (
    request: SubmissionRequest,
    origin: string,
    username: string | null,
    attemptedAt: string,
): Promise<SubmissionReceipt | null> => {
    const status = new URL('/status.php', origin);
    status.searchParams.set('pid', request.problem.id);
    if (username) status.searchParams.set('user', username);
    const response = await fetchStatusPage(
        status,
        { credentials: 'include', cache: 'no-store' },
        { maxRetries: 2 },
    );
    if (!response.ok) return null;
    const document = new DOMParser().parseFromString(
        await response.text(),
        'text/html',
    );
    const attemptedAtMs = Date.parse(attemptedAt);
    if (!Number.isFinite(attemptedAtMs)) return null;
    const candidates = collectHduStatusCandidates(document).filter(
        (candidate) =>
            candidate.problemId === request.problem.id &&
            (!username || candidate.username === username) &&
            candidate.submittedAt !== undefined &&
            candidate.submittedAt >= attemptedAtMs - 2 * 60 * 1000 &&
            candidate.submittedAt <= attemptedAtMs + 10 * 60 * 1000 &&
            Boolean(
                selectLanguageOption(request.language, [
                    { value: 'candidate', label: candidate.language },
                ]),
            ),
    );
    for (const candidate of candidates.slice(0, 20)) {
        const sourceResponse = await fetchStatusPage(
            new URL(`/viewcode.php?rid=${candidate.submissionId}`, origin),
            { credentials: 'include', cache: 'no-store' },
            { maxRetries: 1 },
        );
        if (!sourceResponse.ok) continue;
        const sourceDocument = new DOMParser().parseFromString(
            await sourceResponse.text(),
            'text/html',
        );
        const sources = hduSourceBlocks(sourceDocument);
        if (
            (
                await Promise.all(
                    sources.map((source) =>
                        hduDisplayedSourceMatchesHash(
                            source,
                            request.sourceHash,
                        ),
                    ),
                )
            ).includes(true)
        ) {
            return hduReceipt(request, candidate.submissionId, origin);
        }
    }
    // HDU serves GB2312 pages and reports Code Len. in its legacy two-byte
    // encoding. Non-ASCII source therefore does not round-trip byte-for-byte
    // through viewcode.php, making a UTF-8 hash comparison impossible. As a
    // fallback, accept only one candidate tied to the same user/problem/
    // language, the submit-time second, and the exact legacy code length.
    const legacyLength = hduLegacyCodeLength(request.sourceCode);
    const exactLegacyCandidates = candidates.filter(
        (candidate) =>
            candidate.codeLength === legacyLength &&
            candidate.submittedAt !== undefined &&
            candidate.submittedAt >= attemptedAtMs - 2_000 &&
            candidate.submittedAt <= attemptedAtMs + 30_000,
    );
    if (exactLegacyCandidates.length === 1) {
        return hduReceipt(
            request,
            exactLegacyCandidates[0].submissionId,
            origin,
        );
    }
    return null;
};

export const hduLegacyCodeLength = (source: string): number =>
    Array.from(source.replace(/\r\n?/g, '\n')).reduce(
        (length, character) =>
            length + (character.codePointAt(0)! <= 0x7f ? 1 : 2),
        0,
    );

export const validateHduSourceLength = (
    source: string,
): AdapterPageFailure | null => {
    const length = hduLegacyCodeLength(source);
    const trimmedLength = hduLegacyCodeLength(source.trim());
    if (trimmedLength > 50 && length <= 65536) return null;
    return {
        code: 'invalid_source_length',
        message: `HDU 要求代码大于 50 字节且不超过 65536 字节；当前为 ${length} 字节（去除首尾空白后为 ${trimmedLength} 字节），本次未发送提交。`,
        retryable: false,
    };
};

export const hduSourceBlocks = (document: Document): string[] =>
    Array.from(
        document.querySelectorAll<HTMLElement>(
            'textarea[name="usercode"], textarea#usercode, pre#usercode, pre code',
        ),
    )
        .map((node) =>
            node.tagName === 'TEXTAREA'
                ? (node as HTMLTextAreaElement).value
                : (node.textContent ?? ''),
        )
        .filter((source) => source.length > 0);

export const hduDisplayedSourceMatchesHash = async (
    displayedSource: string,
    expectedHash: string,
): Promise<boolean> =>
    (await hashSource(displayedSource.replace(/\r\n?/g, '\n'))) ===
    expectedHash;

const hashSource = async (source: string): Promise<string> => {
    const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(source),
    );
    return Array.from(new Uint8Array(digest))
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
};

const hduReceipt = (
    request: SubmissionRequest,
    submissionId: string,
    origin: string,
): SubmissionReceipt => {
    const detail = new URL('/status.php', origin);
    detail.searchParams.set('first', String(Number(submissionId) + 1));
    detail.searchParams.set('pid', request.problem.id);
    return {
        jobId: request.jobId,
        submissionId,
        detailUrl: detail.href,
    };
};

/** HDU's status page timestamps are server-local Asia/Shanghai times. */
export const parseHduTimestamp = (value: string): number | undefined => {
    const match = value.match(
        /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/,
    );
    if (!match) return undefined;
    return Date.UTC(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]) - 8,
        Number(match[5]),
        Number(match[6]),
    );
};

const parseHduMemory = (value: string): number | undefined => {
    const match = value.replace(/,/g, '').match(/([\d.]+)\s*(K|KB|M|MB|B)\b/i);
    if (!match) return undefined;
    const amount = Number(match[1]);
    const unit = match[2].toUpperCase();
    if (unit === 'B') return amount;
    if (unit === 'M' || unit === 'MB') return Math.round(amount * 1024 * 1024);
    return Math.round(amount * 1024);
};

export const parseHduStatusDocument = (
    document: Document,
    receipt: SubmissionReceipt,
): Omit<SubmissionEvent, 'sequence' | 'timestamp'> | null => {
    const row = Array.from(
        document.querySelectorAll<HTMLTableRowElement>('tr'),
    ).find(
        (candidate) =>
            candidate
                .querySelector<HTMLElement>(':scope > td')
                ?.textContent?.trim() === receipt.submissionId,
    );
    if (!row) return null;
    const cells = Array.from(row.querySelectorAll<HTMLElement>(':scope > td'));
    if (cells.length < 6) return null;
    const verdict = cells[2]?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (!verdict) return null;
    const state = normalizeVerdict(verdict);
    const timeValue = cells[4]?.textContent?.match(/[\d.]+/)?.[0];
    return {
        protocolVersion: 1,
        jobId: receipt.jobId,
        state,
        submissionId: receipt.submissionId,
        verdict,
        timeMs:
            state === 'judging'
                ? undefined
                : timeValue === undefined
                  ? undefined
                  : Number(timeValue),
        memoryBytes:
            state === 'judging'
                ? undefined
                : parseHduMemory(cells[5]?.textContent ?? ''),
        detailUrl: receipt.detailUrl,
    };
};
