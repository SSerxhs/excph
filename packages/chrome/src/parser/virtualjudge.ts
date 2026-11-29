import {
    createCphProblemMetadata,
    identifyParseProblem,
    type ParsedTask,
} from '@cph/protocol';
import {
    elementsAfterHeadings,
    pairTests,
    parseMemoryLimit,
    parseTimeLimit,
    taskClassName,
} from './dom';
import { outputSectionText } from './outputFormat';

type VjudgeProperty = {
    title?: string;
    content?: string;
};

type VjudgeDescriptionBrief = {
    key?: number | string;
    id?: number | string;
    version?: number | string;
    lang?: string;
    official?: boolean;
    mainOfficial?: boolean;
    publicVisible?: boolean;
    type?: string;
};

export type VjudgeProblemDetail = {
    title?: string;
    oj?: string;
    originOJ?: string;
    probNum?: string;
    originProb?: string;
    enabledDescKeys?: Array<number | string>;
    descBriefs?: VjudgeDescriptionBrief[];
    descriptions?: VjudgeDescriptionBrief[];
    properties?: VjudgeProperty[];
    currentDescKey?: number | string;
    descriptionKey?: number | string;
};

export type VjudgeStatementPayload = {
    lang?: string;
    sections?: Array<{
        title?: string;
        value?: {
            format?: string;
            content?: string;
        };
    }>;
};

const booleanAttribute = (
    element: Element,
    name: string,
): boolean | undefined => {
    const value = element.getAttribute(name);
    if (value === null) return undefined;
    return !/^(?:false|0|no)$/i.test(value);
};

const normalizedBlockText = (element: Element | null): string | undefined => {
    if (!element) return undefined;
    const value =
        element.tagName === 'TEXTAREA'
            ? (element as HTMLTextAreaElement).value
            : element.textContent;
    return value?.replace(/\r\n?/g, '\n').replace(/^\n|\n$/g, '');
};

const contentDocument = (content: string): Document =>
    new DOMParser().parseFromString(
        `<!doctype html><html><body>${content}</body></html>`,
        'text/html',
    );

const sampleBlock = (root: ParentNode): Element | null =>
    root.querySelector('pre, textarea, code');

const testsAfterSampleHeadings = (document: Document): ParsedTask['tests'] => {
    const tests: ParsedTask['tests'] = [];
    const level = (element: Element): number | undefined => {
        const match = element.tagName.match(/^H([1-6])$/);
        return match ? Number(match[1]) : undefined;
    };
    for (const heading of document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
        if (
            !/^(?:(?:samples?|examples?)(?:\s*(?:#?\d+|[ivx]+))?|样例(?:\s*[#：:]?\s*(?:\d+|[一二三四五六七八九十]+))?)\s*[:：]?$/i.test(
                heading.textContent?.trim() ?? '',
            )
        )
            continue;
        const blocks: Element[] = [];
        const headingLevel = level(heading) ?? 6;
        let node = heading.nextElementSibling;
        while (node) {
            const nodeLevel = level(node);
            if (nodeLevel !== undefined && nodeLevel <= headingLevel) break;
            if (node.matches('pre, textarea, code')) blocks.push(node);
            else blocks.push(...node.querySelectorAll('pre, textarea, code'));
            node = node.nextElementSibling;
        }
        if (blocks.length >= 2) {
            tests.push({
                input: normalizedBlockText(blocks[0]) ?? '',
                output: normalizedBlockText(blocks[1]) ?? '',
            });
        }
    }
    return tests;
};

export const parseVirtualJudgeSamples = (
    statement: VjudgeStatementPayload,
): ParsedTask['tests'] => {
    const tests: ParsedTask['tests'] = [];
    const separateInputs: string[] = [];
    const separateOutputs: string[] = [];

    for (const section of statement.sections ?? []) {
        const title = section.title?.trim() ?? '';
        const content = section.value?.content ?? '';
        if (!content) continue;
        const document = contentDocument(content);
        const isSampleSection =
            /^(?:samples?|examples?|样例)(?:\s*[#：:]?\s*(?:\d+|[一二三四五六七八九十]+))?\s*[:：]?$/i.test(
                title,
            );

        for (const table of document.querySelectorAll(
            isSampleSection
                ? 'table'
                : 'table.vjudge_sample, table[class*="sample"]',
        )) {
            for (const row of table.querySelectorAll('tbody tr, tr')) {
                const cells = row.querySelectorAll('td');
                if (cells.length < 2) continue;
                const input = normalizedBlockText(
                    sampleBlock(cells[0]) ?? cells[0],
                );
                const output = normalizedBlockText(
                    sampleBlock(cells[cells.length - 1]) ??
                        cells[cells.length - 1],
                );
                if (
                    /^(?:(?:sample\s*)?input|输入)\s*[:：]?$/i.test(
                        input ?? '',
                    ) &&
                    /^(?:(?:sample\s*)?output|输出)\s*[:：]?$/i.test(
                        output ?? '',
                    )
                )
                    continue;
                if (input !== undefined && output !== undefined)
                    tests.push({ input, output });
            }
        }
        if (tests.length > 0) continue;

        const labeled = pairTests(
            elementsAfterHeadings(
                document,
                /^(?:sample\s*|example\s*)?(?:input|样例输入|输入样例)(?:\s*[#：:]?\s*\d+)?\s*[:：]?$/i,
            ),
            elementsAfterHeadings(
                document,
                /^(?:sample\s*|example\s*)?(?:output|样例输出|输出样例)(?:\s*[#：:]?\s*\d+)?\s*[:：]?$/i,
            ),
        );
        if (labeled.length > 0) {
            tests.push(...labeled);
            continue;
        }

        const grouped = testsAfterSampleHeadings(document);
        if (grouped.length > 0) {
            tests.push(...grouped);
            continue;
        }

        const pairedInputs = document.querySelectorAll(
            '.sample-test .input pre, .input pre, [class*="sampleInput"] pre',
        );
        const pairedOutputs = document.querySelectorAll(
            '.sample-test .output pre, .output pre, [class*="sampleOutput"] pre',
        );
        const pairedCount = Math.min(pairedInputs.length, pairedOutputs.length);
        for (let index = 0; index < pairedCount; index += 1) {
            tests.push({
                input: normalizedBlockText(pairedInputs[index]) ?? '',
                output: normalizedBlockText(pairedOutputs[index]) ?? '',
            });
        }
        if (pairedCount > 0) continue;

        const allBlocks = document.querySelectorAll('pre, textarea, code');
        if (isSampleSection && allBlocks.length >= 2) {
            for (let index = 0; index + 1 < allBlocks.length; index += 2) {
                tests.push({
                    input: normalizedBlockText(allBlocks[index]) ?? '',
                    output: normalizedBlockText(allBlocks[index + 1]) ?? '',
                });
            }
            continue;
        }

        const block =
            normalizedBlockText(sampleBlock(document)) ??
            (/^(?:sample\s*|example\s*)?(?:input|output|样例输入|输入样例|样例输出|输出样例)(?:\s*[#：:]?\s*\d+)?\s*[:：]?$/i.test(
                title,
            )
                ? normalizedBlockText(document.body)
                : undefined) ??
            (section.value?.format &&
            !/^html$/i.test(section.value.format) &&
            content.trim()
                ? content.replace(/\r\n?/g, '\n').replace(/^\n|\n$/g, '')
                : undefined);
        if (block === undefined) continue;
        if (/^(?:sample\s*)?input|样例输入|输入样例/i.test(title))
            separateInputs.push(block);
        if (/^(?:sample\s*)?output|样例输出|输出样例/i.test(title))
            separateOutputs.push(block);
    }

    if (tests.length === 0) {
        const count = Math.min(separateInputs.length, separateOutputs.length);
        for (let index = 0; index < count; index += 1) {
            tests.push({
                input: separateInputs[index],
                output: separateOutputs[index],
            });
        }
    }
    return tests;
};

const statementDiagnostic = (statement: VjudgeStatementPayload): string =>
    JSON.stringify(
        (statement.sections ?? []).slice(0, 12).map((section) => {
            const document = contentDocument(section.value?.content ?? '');
            return {
                title: section.title?.trim().slice(0, 30) ?? '',
                format: section.value?.format ?? '',
                pre: document.querySelectorAll('pre').length,
                code: document.querySelectorAll('code').length,
                table: document.querySelectorAll('table').length,
            };
        }),
    ).slice(0, 500);

const propertyText = (
    detail: VjudgeProblemDetail,
    names: RegExp,
): string | undefined =>
    detail.properties?.find((property) =>
        names.test(property.title?.trim() ?? ''),
    )?.content;

export const buildVirtualJudgeTask = (
    detail: VjudgeProblemDetail,
    statement: VjudgeStatementPayload,
    url: URL,
): ParsedTask => {
    const identity = identifyParseProblem(url.href);
    const metadata = createCphProblemMetadata(
        url.href,
        'cph-browser/virtualjudge-api',
    );
    if (!identity || identity.oj !== 'virtualjudge' || !metadata)
        throw new Error('unsupported_problem_url');
    const tests = parseVirtualJudgeSamples(statement);
    if (tests.length === 0)
        throw new Error(
            `parser_outdated: VJudge 题面中没有找到成对样例。题面结构：${statementDiagnostic(statement)}`,
        );
    const title = detail.title?.trim();
    if (!title) throw new Error('parser_outdated: VJudge 详情中没有题目名称。');

    const time = propertyText(detail, /^(?:time_limit|time limit)$/i);
    const memory = propertyText(
        detail,
        /^(?:mem_limit|memory limit|mem limit)$/i,
    );
    let outputFormat: string | undefined;
    try {
        const sections = statement.sections?.filter((section) => /^(?:output(?:\s+(?:format|specification))?|输出(?:格式|描述|说明)?)\s*[:：]?$/i.test(section.title?.trim() ?? '')) ?? [];
        const content = sections[0]?.value?.content;
        if (sections.length === 1 && typeof content === 'string' && content.length <= 65536) outputFormat = outputSectionText(contentDocument(content).body);
    } catch {
        // Output metadata is optional; keep the existing task and samples.
    }
    return {
        name: title,
        group: `VJudge · ${detail.oj ?? detail.originOJ ?? identity.problemId.split('-')[0]}`,
        url: identity.canonicalUrl,
        interactive: false,
        memoryLimit: parseMemoryLimit(memory),
        timeLimit: parseTimeLimit(time),
        tests,
        ...(outputFormat ? { outputFormat } : {}),
        testType: 'single',
        input: { type: 'stdin' },
        output: { type: 'stdout' },
        languages: {
            java: { mainClass: 'Main', taskClass: taskClassName(title) },
        },
        batch: { id: crypto.randomUUID(), size: 1 },
        cph: metadata,
    };
};

const embeddedJsonFromDocument = <T>(document: Document, label: string): T => {
    const raw = document.querySelector<HTMLTextAreaElement>(
        'textarea.data-json-container, body > textarea',
    )?.value;
    if (!raw?.trim())
        throw new Error(`parser_outdated: VJudge ${label}缺少结构化数据。`);
    try {
        const value = JSON.parse(raw) as T | { data?: T };
        return ((value as { data?: T }).data ?? value) as T;
    } catch {
        throw new Error(`parser_outdated: VJudge ${label}数据格式已经变化。`);
    }
};

const embeddedJson = <T>(html: string, label: string): T =>
    embeddedJsonFromDocument<T>(
        new DOMParser().parseFromString(html, 'text/html'),
        label,
    );

export const parseVirtualJudgeDetailDocument = (
    document: Document,
    url: URL,
): VjudgeProblemDetail => {
    const detail = embeddedJsonFromDocument<VjudgeProblemDetail>(
        document,
        '题目详情',
    );
    const problemId = decodeURIComponent(url.pathname.split('/').pop() ?? '');
    const separator = problemId.indexOf('-');
    const pageDescriptions = Array.from(
        document.querySelectorAll<HTMLElement>(
            '#prob-descs li[data-key], #prob-descs [data-key]',
        ),
    ).map((element) => ({
        key: element.dataset.key,
        version: element.dataset.version,
        lang: element.dataset.lang,
        type: element.dataset.type,
        official: booleanAttribute(element, 'data-official'),
        mainOfficial: booleanAttribute(element, 'data-main-official'),
        publicVisible: booleanAttribute(element, 'data-public-visible'),
    }));
    const selected = document.querySelector<HTMLElement>(
        '#prob-descs .active[data-key], #prob-descs [aria-selected="true"][data-key]',
    );
    const title =
        document.querySelector('#prob-title h2')?.textContent?.trim() ||
        document.querySelector('#prob-title')?.textContent?.trim() ||
        detail.title?.trim();

    return {
        ...detail,
        title,
        oj:
            detail.oj ??
            detail.originOJ ??
            (separator > 0 ? problemId.slice(0, separator) : undefined),
        probNum:
            detail.probNum ??
            detail.originProb ??
            (separator > 0 ? problemId.slice(separator + 1) : undefined),
        descriptions:
            pageDescriptions.length > 0
                ? pageDescriptions
                : detail.descriptions,
        currentDescKey:
            selected?.dataset.key ??
            detail.currentDescKey ??
            detail.descriptionKey,
    };
};

export const selectVirtualJudgeDescription = (
    detail: VjudgeProblemDetail,
    preferredLanguage = '',
): VjudgeDescriptionBrief | undefined => {
    const briefs = detail.descBriefs ?? detail.descriptions ?? [];
    const enabled = new Set(
        (detail.enabledDescKeys ?? []).map((value) => String(value)),
    );
    const explicit = detail.currentDescKey ?? detail.descriptionKey;
    const candidates = briefs.filter((brief) => {
        const key = brief.key ?? brief.id;
        return (
            key !== undefined &&
            brief.publicVisible !== false &&
            (enabled.size === 0 || enabled.has(String(key)))
        );
    });
    const language = preferredLanguage.toLowerCase().split('-')[0];
    return candidates.sort((left, right) => {
        const score = (brief: VjudgeDescriptionBrief): number => {
            const key = brief.key ?? brief.id;
            return (
                (explicit !== undefined && String(key) === String(explicit)
                    ? 100
                    : 0) +
                (language && brief.lang?.toLowerCase().startsWith(language)
                    ? 20
                    : 0) +
                (brief.mainOfficial ? 10 : 0) +
                (brief.official ? 5 : 0) +
                (brief.type === 'main' ? 2 : 0)
            );
        };
        return (
            score(right) - score(left) ||
            Number(right.version ?? 0) - Number(left.version ?? 0)
        );
    })[0];
};

const fetchHtml = async (url: URL, label: string): Promise<string> => {
    const response = await fetch(url, {
        credentials: 'include',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    if (!response.ok)
        throw new Error(`VJudge ${label}返回 HTTP ${response.status}。`);
    const html = await response.text();
    if (html.length > 5_000_000)
        throw new Error(`VJudge ${label}响应异常过大，已停止解析。`);
    return html;
};

export const fetchVirtualJudgeTask = async (
    url: URL,
    pageDocument: Document = document,
): Promise<ParsedTask> => {
    const detail = parseVirtualJudgeDetailDocument(pageDocument, url);
    const brief = selectVirtualJudgeDescription(
        detail,
        document.documentElement.lang || navigator.language,
    );
    const key = brief?.key ?? brief?.id;
    if (key === undefined) throw new Error('VJudge 当前没有可读取的题面版本。');
    const statementUrl = new URL(
        `/problem/description/${encodeURIComponent(String(key))}`,
        url.origin,
    );
    if (brief?.version !== undefined)
        statementUrl.search = String(brief.version);
    const statement = embeddedJson<VjudgeStatementPayload>(
        await fetchHtml(statementUrl, '题面'),
        '题面',
    );
    return buildVirtualJudgeTask(detail, statement, url);
};
