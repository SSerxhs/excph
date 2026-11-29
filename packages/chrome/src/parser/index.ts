import { createCphProblemMetadata, identifyParseProblem } from '@cph/protocol';
import {
    elementsAfterHeadings,
    elementsInsideExampleSections,
    pairTests,
    parseMemoryLimit,
    parseTimeLimit,
    preText,
    taskClassName,
    text,
} from './dom';
import type { ParsedTask, ProblemParser } from './types';
import { codeforcesSamples } from './codeforces';
import { extractOutputFormat } from './outputFormat';
import { allowedPdfStatementUrl } from './pdfUrl';

const problemTitle = (document: Document): string =>
    text(
        document,
        '.problem-statement .title',
        '.terminal-topic-title',
        'h2.title',
        '.problem-content-title',
        '.title-block h1',
        '#problem_title',
        '#problem-name',
        '.problem-title',
        '.book-page-heading',
        '.problem-content .section__title',
        '#problem-name h1',
        '.text-darkest.font-bold.text-lg',
        '[data-testid="problem-title"]',
        '[data-e2e="problem-title"]',
        // UOJ/QOJ renders a site-brand <h1> before the actual problem title.
        // Prefer the dedicated standalone/contest title nodes.
        'h1.page-header.text-center',
        '.page-header.row > h1.text-center',
        'main h1',
        'article h1',
        'h1',
        'h2',
    ) ?? document.title.replace(/\s*[-|].*$/, '').trim();

const groupName = (document: Document, fallback: string): string =>
    text(
        document,
        '.contest-name',
        '.contest-title',
        '.title-block h3',
        '.page-header.row > h1.text-left small',
        '.rtable th a[href*="/contest/"]',
        '.breadcrumb a:nth-last-child(2)',
    ) ?? fallback;

const createTask = (
    document: Document,
    url: URL,
    parser: Pick<ProblemParser, 'id'>,
    tests: ParsedTask['tests'],
    limitsText?: string,
): ParsedTask => {
    const identity = identifyParseProblem(url.href);
    const metadata = createCphProblemMetadata(
        url.href,
        `cph-browser/${parser.id}`,
    );
    if (!identity || !metadata) throw new Error('unsupported_problem_url');
    const name = problemTitle(document);
    const outputFormat = extractOutputFormat(document, url);
    return {
        name,
        group: groupName(document, identity.oj),
        url: identity.canonicalUrl,
        interactive: /\binteractive (?:task|problem)\b|交互题|交互式/.test(
            document.body?.textContent?.toLowerCase() ?? '',
        ),
        memoryLimit: parseMemoryLimit(limitsText ?? document.body?.textContent),
        timeLimit: parseTimeLimit(limitsText ?? document.body?.textContent),
        tests,
        ...(outputFormat ? { outputFormat } : {}),
        testType: 'single',
        input: { type: 'stdin' },
        output: { type: 'stdout' },
        languages: {
            java: { mainClass: 'Main', taskClass: taskClassName(name) },
        },
        batch: { id: crypto.randomUUID(), size: 1 },
        cph: metadata,
    };
};

const codeforces: ProblemParser = {
    id: 'codeforces',
    matches: (url) => identifyParseProblem(url.href)?.oj === 'codeforces',
    parse(document, url) {
        const statement = document.querySelector('.problem-statement');
        if (!statement && findPdfStatementUrl(document, url)) {
            const task = createTask(document, url, this, []);
            task.name = identifyParseProblem(url.href)?.index ?? task.name;
            return task;
        }
        if (!statement)
            throw new Error('parser_outdated: codeforces statement');
        const task = createTask(
            document,
            url,
            this,
            codeforcesSamples(statement),
            text(statement, '.header'),
        );
        const inputFile = text(statement, '.input-file');
        const outputFile = text(statement, '.output-file');
        if (inputFile && !/standard input|stdin/i.test(inputFile))
            task.input = { type: 'file', fileName: limitValue(inputFile) };
        if (outputFile && !/standard output|stdout/i.test(outputFile))
            task.output = { type: 'file', fileName: limitValue(outputFile) };
        return task;
    },
};

const luogu: ProblemParser = {
    id: 'luogu',
    matches: (url) => identifyParseProblem(url.href)?.oj === 'luogu',
    parse(document, url) {
        const context =
            document.querySelector('#lentille-context')?.textContent;
        if (context) {
            try {
                const data = JSON.parse(context).data;
                const problem = data.problem;
                if (problem) {
                    const task = createTask(
                        document,
                        url,
                        this,
                        (problem.samples ?? []).map((sample: string[]) => ({
                            input: sample[0] ?? '',
                            output: sample[1] ?? '',
                        })),
                    );
                    task.name =
                        `${problem.pid ?? ''} ${problem.name ?? ''}`.trim();
                    task.timeLimit = Math.max(
                        ...(problem.limits?.time ?? [1000]),
                    );
                    task.memoryLimit = Math.floor(
                        Math.max(...(problem.limits?.memory ?? [1024 * 1024])) /
                            1024,
                    );
                    task.group = data.contest?.name ?? task.group;
                    return task;
                }
            } catch {
                // Continue with visible DOM. This also works when login/proxy rules
                // prevent the optional JSON context from being available.
            }
        }
        const samples = Array.from(document.querySelectorAll('.io-sample'));
        return createTask(
            document,
            url,
            this,
            samples.flatMap((sample) => {
                const blocks = sample.querySelectorAll('pre');
                return blocks.length >= 2
                    ? [
                          {
                              input: blocks[0].textContent ?? '',
                              output: blocks[1].textContent ?? '',
                          },
                      ]
                    : [];
            }),
            text(document, '.stat'),
        );
    },
};

export const parseNowcoderAcmDocument = (
    document: Document,
    url: URL,
    parserId = 'nowcoder',
): ParsedTask => {
    // The ACM terminal keeps an exact, hidden copy of every sample for its
    // own "load sample" action. Prefer it over positional <pre> selectors:
    // each visible sample may contain a third "说明" <pre> block.
    const hidden = Array.from(
        document.querySelectorAll<HTMLElement>('.js-sample-io'),
    ).flatMap((sample) => {
        const input = sample.querySelector<HTMLTextAreaElement>(
            'textarea[data-type="input"]',
        );
        const output = sample.querySelector<HTMLTextAreaElement>(
            'textarea[data-type="output"]',
        );
        return input && output
            ? [{ input: input.value, output: output.value }]
            : [];
    });
    const visible = Array.from(
        document.querySelectorAll<HTMLElement>('.question-oi'),
    ).flatMap((sample) => {
        let input: HTMLElement | null = null;
        let output: HTMLElement | null = null;
        for (const section of sample.querySelectorAll<HTMLElement>(
            '.question-oi-mod',
        )) {
            const heading = text(section, 'h2') ?? '';
            if (/^输入/.test(heading)) input = section;
            if (/^输出/.test(heading)) output = section;
        }
        const inputValue =
            input?.querySelector<HTMLTextAreaElement>('textarea')?.value ??
            input?.querySelector('pre')?.textContent;
        const outputValue =
            output?.querySelector<HTMLTextAreaElement>('textarea')?.value ??
            output?.querySelector('pre')?.textContent;
        return inputValue !== undefined && outputValue !== undefined
            ? [{ input: inputValue, output: outputValue }]
            : [];
    });
    const limits = text(document, '.question-intr')?.replace(
        /(\d)\s*M\b/gi,
        '$1 MB',
    );
    return createTask(
        document,
        url,
        { id: parserId },
        hidden.length > 0 ? hidden : visible,
        limits,
    );
};

const nowcoder: ProblemParser = {
    id: 'nowcoder',
    matches: (url) => identifyParseProblem(url.href)?.oj === 'nowcoder',
    parse(document, url) {
        return parseNowcoderAcmDocument(document, url, this.id);
    },
};

const selectors: Array<{
    id: string;
    input: string;
    output: string;
    limits?: string;
}> = [];

const simpleParsers: ProblemParser[] = selectors.map((config) => ({
    id: config.id,
    matches: (url) => identifyParseProblem(url.href)?.oj === config.id,
    parse(document, url) {
        return createTask(
            document,
            url,
            this,
            pairTests(
                document.querySelectorAll(config.input),
                document.querySelectorAll(config.output),
            ),
            config.limits ? text(document, config.limits) : undefined,
        );
    },
}));

const atcoder: ProblemParser = {
    id: 'atcoder',
    matches: (url) => identifyParseProblem(url.href)?.oj === 'atcoder',
    parse(document, url) {
        const statement = document.querySelector('#task-statement');
        if (!statement) throw new Error('parser_outdated: atcoder statement');
        const requestedLanguage = url.searchParams.get('lang');
        const root =
            (requestedLanguage === 'ja'
                ? statement.querySelector('.lang-ja')
                : statement.querySelector('.lang-en')) ??
            statement.querySelector('.lang-en, .lang-ja') ??
            statement;
        const inputs = elementsAfterHeadings(
            root,
            /^(?:sample\s+input|input\s+example|example\s+input|入力例|サンプル入力)\s*\d*/i,
        );
        const outputs = elementsAfterHeadings(
            root,
            /^(?:sample\s+output|output\s+example|example\s+output|出力例|サンプル出力)\s*\d*/i,
        );
        const limits = Array.from(document.querySelectorAll('p')).find(
            (node) =>
                /time\s+limit/i.test(node.textContent ?? '') &&
                /memory\s+limit/i.test(node.textContent ?? ''),
        )?.textContent;
        const task = createTask(
            document,
            url,
            this,
            pairTests(inputs, outputs),
            limits,
        );
        const title = text(document, '.h2')
            ?.replace(/\s*Editorial\s*$/i, '')
            .trim();
        if (title) task.name = title;
        return task;
    },
};

const yosupo: ProblemParser = {
    id: 'yosupo',
    matches: (url) => identifyParseProblem(url.href)?.oj === 'yosupo',
    parse(document, url) {
        const tests: ParsedTask['tests'] = [];
        for (const heading of Array.from(document.querySelectorAll('h3'))) {
            if (!/^#\d+$/.test(heading.textContent?.trim() ?? '')) continue;
            const blocks: Element[] = [];
            let candidate = heading.nextElementSibling;
            while (candidate && blocks.length < 2) {
                if (/^H[1-6]$/.test(candidate.tagName)) break;
                const pre =
                    candidate.tagName === 'PRE'
                        ? candidate
                        : candidate.querySelector('pre');
                if (pre) blocks.push(pre);
                candidate = candidate.nextElementSibling;
            }
            if (blocks.length === 2) {
                tests.push({
                    input: preText(blocks[0]),
                    output: preText(blocks[1]),
                });
            }
        }
        const task = createTask(document, url, this, tests);
        task.group = 'Library Checker';
        return task;
    },
};

const hdu: ProblemParser = {
    id: 'hdu',
    matches: (url) => identifyParseProblem(url.href)?.oj === 'hdu',
    parse(document, url) {
        const sampleBlocks = (pattern: RegExp): Element[] =>
            Array.from(
                document.querySelectorAll<HTMLElement>('.panel_title'),
            ).flatMap((heading) => {
                if (!pattern.test(heading.textContent?.trim() ?? '')) return [];
                const content = heading.nextElementSibling;
                const pre =
                    content?.matches('.panel_content') &&
                    content.querySelector('pre');
                return pre ? [pre] : [];
            });
        const bodyText = document.body?.textContent ?? '';
        const task = createTask(
            document,
            url,
            this,
            pairTests(
                sampleBlocks(/^sample\s+input$/i),
                sampleBlocks(/^sample\s+output$/i),
            ),
            bodyText,
        );
        // HDU publishes limits as Java/Others. exCPH's supported native and
        // scripting languages use the second (Others) value, not Java's first.
        const time = bodyText.match(
            /time\s+limit\s*:\s*[\d.]+\s*\/\s*([\d.]+)\s*ms\b/i,
        );
        const memory = bodyText.match(
            /memory\s+limit\s*:\s*[\d.]+\s*\/\s*([\d.]+)\s*k(?:b)?\b/i,
        );
        if (time) task.timeLimit = Math.round(Number(time[1]));
        if (memory) task.memoryLimit = Math.floor(Number(memory[1]) / 1024);
        return task;
    },
};

const structuredSamples: ProblemParser = {
    id: 'structured-samples',
    matches(url) {
        const oj = identifyParseProblem(url.href)?.oj;
        return Boolean(
            oj &&
            ['codechef', 'kattis', 'hydro', 'libreoj', 'virtualjudge'].includes(
                oj,
            ),
        );
    },
    parse(document, url) {
        const oj = identifyParseProblem(url.href)?.oj;
        let tests: ParsedTask['tests'] = [];
        if (oj === 'libreoj') {
            const inputPre = document.querySelectorAll(
                '[class*="_sampleInput_"] pre',
            );
            const outputPre = document.querySelectorAll(
                '[class*="_sampleOutput_"] pre',
            );
            tests = pairTests(
                inputPre.length
                    ? inputPre
                    : document.querySelectorAll(
                          '[class*="_sampleInput_"] code',
                      ),
                outputPre.length
                    ? outputPre
                    : document.querySelectorAll(
                          '[class*="_sampleOutput_"] code',
                      ),
            );
        } else if (oj === 'kattis') {
            tests = Array.from(document.querySelectorAll('.sample')).flatMap(
                (sample) => {
                    // Kattis' server HTML omits <tbody>; browsers insert it but
                    // lightweight DOM implementations and saved fixtures do not.
                    const rows = sample.querySelectorAll('tr');
                    const cells = rows
                        .item(rows.length - 1)
                        ?.querySelectorAll('td');
                    const input = cells?.item(0)?.querySelector('pre');
                    const output = cells
                        ?.item(cells.length - 1)
                        ?.querySelector('pre');
                    return input || output
                        ? [
                              {
                                  input: input?.textContent ?? '',
                                  output: output?.textContent ?? '',
                              },
                          ]
                        : [];
                },
            );
        } else {
            if (oj === 'hydro') {
                tests = pairTests(
                    document.querySelectorAll(
                        'pre code[class*="language-input"]',
                    ),
                    document.querySelectorAll(
                        'pre code[class*="language-output"]',
                    ),
                );
            }
            const containers = [
                ...document.querySelectorAll(
                    'div[class^="_input_output__table_"], .sample',
                ),
            ];
            if (tests.length === 0)
                tests = containers.flatMap((container) => {
                    const preBlocks = container.querySelectorAll('pre');
                    const blocks =
                        preBlocks.length >= 2
                            ? preBlocks
                            : container.querySelectorAll('code');
                    return blocks.length >= 2
                        ? [
                              {
                                  input: blocks[0].textContent ?? '',
                                  output:
                                      blocks[blocks.length - 1].textContent ??
                                      '',
                              },
                          ]
                        : [];
                });
            if (tests.length === 0) {
                const blocks = document.querySelectorAll(
                    'pre[class^="_sampleDataPre_"], .vjudge_sample pre',
                );
                tests = pairTests(
                    Array.from(blocks).filter((_, index) => index % 2 === 0),
                    Array.from(blocks).filter((_, index) => index % 2 === 1),
                );
            }
            if (tests.length === 0 && oj === 'hydro') {
                tests = pairTests(
                    elementsAfterHeadings(
                        document,
                        /^(?:sample\s+input|example\s+input|样例输入|输入样例)/i,
                    ),
                    elementsAfterHeadings(
                        document,
                        /^(?:sample\s+output|example\s+output|样例输出|输出样例)/i,
                    ),
                );
            }
        }
        const task = createTask(
            document,
            url,
            { ...this, id: oj ?? this.id },
            tests,
            text(
                document,
                '.metadata-grid',
                'div[class^="_moreInfo__container_"]',
                '.problem-info',
                '[class*="_labels_"]',
            ),
        );
        if (oj === 'libreoj') {
            // LOJ's h1 also contains the locale dropdown. Its first direct
            // span is the exact rendered display id and problem title.
            const exactTitle = text(
                document,
                'h1[class*="_header_"] > span',
                '[class*="_titleSection_"] h1 > span',
            );
            if (exactTitle) task.name = exactTitle;
        }
        if (oj === 'hydro') {
            // Hydro exposes the effective limits in its page bootstrap data even
            // when the visible statement has no limit card.
            const bootstrap = Array.from(
                document.querySelectorAll('script'),
            ).find((script) =>
                script.textContent?.includes('window.UiContextNew'),
            )?.textContent;
            const time = bootstrap?.match(/\\?"timeMax\\?"\s*:\s*(\d+)/);
            const memory = bootstrap?.match(/\\?"memoryMax\\?"\s*:\s*(\d+)/);
            if (time) task.timeLimit = Number(time[1]);
            if (memory) task.memoryLimit = Number(memory[1]);
        }
        return task;
    },
};

const labeledPreSamples: ProblemParser = {
    id: 'labeled-pre',
    matches(url) {
        const oj = identifyParseProblem(url.href)?.oj;
        return oj === 'leetcode' || oj === 'spoj';
    },
    parse(document, url) {
        const identity = identifyParseProblem(url.href);
        const tests = Array.from(document.querySelectorAll('pre')).flatMap(
            (block) => {
                const value = block.textContent ?? '';
                const input = value.match(
                    /(?:Example\s+Input|Sample\s+Input|Input)\s*:\s*([\s\S]*?)(?=(?:Example\s+Output|Sample\s+Output|Output)\s*:)/i,
                )?.[1];
                const output = value.match(
                    /(?:Example\s+Output|Sample\s+Output|Output)\s*:\s*([\s\S]*?)(?=(?:Explanation|Constraints?)\s*:|$)/i,
                )?.[1];
                return input !== undefined && output !== undefined
                    ? [{ input: input.trim(), output: output.trim() }]
                    : [];
            },
        );
        if (tests.length === 0 && identity?.oj === 'leetcode') {
            // Current LeetCode renders each example as labeled paragraphs,
            // rather than one <pre>. Keep each Input/Output in its own example.
            const root = document.querySelector('[data-track-load="description_content"], [data-qd-rendered-description]');
            let inExample = false;
            let input: string | undefined;
            for (const paragraph of Array.from(root?.querySelectorAll('p') ?? [])) {
                const label = paragraph.firstElementChild;
                if (label?.tagName !== 'STRONG') continue;
                const name = label.textContent?.trim() ?? '';
                if (/^Example\s+\d+\s*:$/i.test(name)) {
                    inExample = true;
                    input = undefined;
                    continue;
                }
                if (!inExample || !/^(?:Input|Output)\s*:$/i.test(name)) continue;
                const clone = paragraph.cloneNode(true) as Element;
                clone.firstElementChild?.remove();
                const value = preText(clone).trim();
                if (/^Input/i.test(name)) input = value;
                else if (input !== undefined) {
                    tests.push({ input, output: value });
                    input = undefined;
                    inExample = false;
                }
            }
        }
        return createTask(
            document,
            url,
            { ...this, id: identity?.oj ?? this.id },
            tests,
        );
    },
};

const qojPtaParser: ProblemParser = {
    id: 'qoj-pta',
    matches(url) {
        const oj = identifyParseProblem(url.href)?.oj;
        return oj === 'qoj' || oj === 'pta';
    },
    parse(document, url) {
        const identity = identifyParseProblem(url.href);
        const nestedInputs = elementsInsideExampleSections(
            document,
            /^(?:input|输入)\s*(?:[#：:]?\s*\d+)?\s*[:：]?$/i,
        );
        const nestedOutputs = elementsInsideExampleSections(
            document,
            /^(?:output|输出)\s*(?:[#：:]?\s*\d+)?\s*[:：]?$/i,
        );
        const inputs =
            nestedInputs.length > 0
                ? nestedInputs
                : elementsAfterHeadings(
                      document,
                      /^(?:sample\s*)?(?:input|input example|example input|\u6837\u4f8b\u8f93\u5165|\u8f93\u5165\u6837\u4f8b)/i,
                      { acceptImmediateContainer: identity?.oj === 'pta' },
                  );
        const outputs =
            nestedOutputs.length > 0
                ? nestedOutputs
                : elementsAfterHeadings(
                      document,
                      /^(?:sample\s*)?(?:output|output example|example output|\u6837\u4f8b\u8f93\u51fa|\u8f93\u51fa\u6837\u4f8b)/i,
                      { acceptImmediateContainer: identity?.oj === 'pta' },
                  );
        return createTask(
            document,
            url,
            { ...this, id: identity?.oj ?? this.id },
            pairTests(inputs, outputs),
        );
    },
};

const headingParser: ProblemParser = {
    id: 'heading-samples',
    matches: (url) => Boolean(identifyParseProblem(url.href)),
    parse(document, url) {
        const identity = identifyParseProblem(url.href);
        const inputs = elementsAfterHeadings(
            document,
            /^(?:sample\s+input|input example|example input|样例输入|输入样例|入力例|サンプル入力)/i,
        );
        const outputs = elementsAfterHeadings(
            document,
            /^(?:sample\s+output|output example|example output|样例输出|输出样例|出力例|サンプル出力)/i,
        );
        return createTask(
            document,
            url,
            { ...this, id: identity?.oj ?? this.id },
            pairTests(inputs, outputs),
        );
    },
};

const parsers: ProblemParser[] = [
    codeforces,
    luogu,
    nowcoder,
    atcoder,
    yosupo,
    hdu,
    ...simpleParsers,
    structuredSamples,
    labeledPreSamples,
    qojPtaParser,
    headingParser,
];

export const parserForUrl = (url: URL): ProblemParser | undefined =>
    parsers.find((parser) => parser.matches(url));

export const parseCurrentTask = (document: Document, url: URL): ParsedTask => {
    return parseCurrentTaskWithOptions(document, url);
};

export const parseCurrentTaskWithOptions = (
    document: Document,
    url: URL,
    options: { allowEmptyTests?: boolean } = {},
): ParsedTask => {
    const parser = parserForUrl(url);
    if (!parser) throw new Error('unsupported_problem_url');
    const task = parser.parse(document, url);
    if (!task.name || (!options.allowEmptyTests && task.tests.length === 0)) {
        throw new Error(
            `parser_outdated: ${parser.id} 页面缺少题目标题或完整样例`,
        );
    }
    return task;
};

export const findPdfStatementUrl = (
    document: Document,
    pageUrl: URL,
): string | undefined => {
    const candidates: Array<{ url: string; score: number }> = [];
    const add = (raw: string | null, label: string, baseScore: number) => {
        if (!raw || raw.trim().startsWith('#')) return;
        let url: URL;
        try {
            url = new URL(raw, pageUrl);
        } catch {
            return;
        }
        if (!allowedPdfStatementUrl(url, pageUrl)) return;
        if (url.hostname === 'qoj.ac' || url.hostname.endsWith('.qoj.ac')) {
            // Statement/language tabs are HTML pages, even when their URL or
            // label contains "statement". The PDF lives at download.php.
            if (/^\/(?:contest\/\d+\/)?problem\/\d+(?:\/statement\/[^/]+)?\/?$/i.test(url.pathname)) return;
            // The Attachments tab downloads a problem archive, not its PDF.
            const type = url.searchParams.get('type');
            if (/\/download\.php$/i.test(url.pathname) && type && type !== 'statement') return;
        }
        const value = `${url.pathname}${url.search}`;
        const description = `${label} ${value}`.toLowerCase();
        if (/editorial|tutorial|solution|题解/.test(description)) return;
        let score = baseScore;
        if (/\.pdf(?:$|[?#])/i.test(url.href)) score += 100;
        if (/download\.php|attachment|statement/i.test(value)) score += 35;
        if (/\bpdf\b|statement|problem|题面/i.test(label)) score += 45;
        if (score < 35) return;
        candidates.push({ url: url.href, score });
    };
    for (const element of document.querySelectorAll<HTMLElement>(
        'embed[src], iframe[src], object[data], a[href]',
    )) {
        const tag = element.tagName.toLowerCase();
        const raw =
            tag === 'object'
                ? element.getAttribute('data')
                : tag === 'a'
                  ? element.getAttribute('href')
                  : element.getAttribute('src');
        const type = element.getAttribute('type') ?? '';
        const label = `${element.textContent ?? ''} ${element.getAttribute('title') ?? ''} ${element.getAttribute('aria-label') ?? ''} ${type}`;
        add(
            raw,
            label,
            /application\/pdf/i.test(type) ? 120 : tag === 'a' ? 0 : 30,
        );
    }
    return candidates.sort((left, right) => right.score - left.score)[0]?.url;
};

const limitValue = (label: string): string =>
    (label.split(/[:：]/).pop() ?? label)
        .replace(/^(?:input|output)(?:\s+file)?\s*/i, '')
        .trim();

export type { ParsedTask } from './types';
