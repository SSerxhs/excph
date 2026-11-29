import {
    getDocument,
    GlobalWorkerOptions,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { ParsedTest } from './types';
import { parseMemoryLimit, parseTimeLimit } from './dom';
import {
    findPdfSampleBox,
    readPdfRules,
    type PdfRules,
    type PdfSampleBox,
} from './pdf-rules';

if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    GlobalWorkerOptions.workerSrc = chrome.runtime.getURL(
        'dist/pdf.worker.min.mjs',
    );
}

export type PdfSpan = {
    page: number;
    x: number;
    y: number;
    width: number;
    height: number;
    text: string;
};

type PdfCluster = PdfSpan;

const SAMPLE_INPUT =
    /^(?:sample\s*input|input\s*(?:sample|example)|example\s*input)\s*(?:[#:]?\s*\(?\d+\)?)?\s*[:：]?$/i;
const SAMPLE_OUTPUT =
    /^(?:sample\s*output|output\s*(?:sample|example)|example\s*output)\s*(?:[#:]?\s*\(?\d+\)?)?\s*[:：]?$/i;
const SECTION_HEADING =
    /^(?:problem|description|input|output|constraints?|explanation|notes?|hints?|subtasks?|scoring)\s*[:：]?$/i;
// A sample explanation may start on the same line as its heading.
const SAMPLE_EXPLANATION =
    /^(?:explanation\s+(?:of|for)\s+(?:the\s+)?sample\s*#?\s*\d+|sample\s*#?\s*\d+\s+explanation)\s*(?:[:：]|$)/i;

const normalizedText = (value: string): string =>
    value
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .trim();

const compactText = (value: string): string =>
    normalizedText(value).replace(/\s+/g, '');

const isSampleInput = (value: string): boolean =>
    SAMPLE_INPUT.test(normalizedText(value)) ||
    /^(?:样例输入|输入样例|输入示例)(?:[#：:]?[（(]?\d+[）)]?)?[：:]?$/.test(
        compactText(value),
    );

const isSampleOutput = (value: string): boolean =>
    SAMPLE_OUTPUT.test(normalizedText(value)) ||
    /^(?:样例输出|输出样例|输出示例)(?:[#：:]?[（(]?\d+[）)]?)?[：:]?$/.test(
        compactText(value),
    );

const isSectionHeading = (value: string): boolean =>
    SECTION_HEADING.test(normalizedText(value)) ||
    SAMPLE_EXPLANATION.test(normalizedText(value)) ||
    /^(?:样例|示例)(?:[#：:]?[（(]?\d+[）)]?)?(?:说明|解释)(?:[:：]|$)/.test(
        compactText(value),
    ) ||
    /^(?:题目描述|输入(?:格式)?|输出(?:格式)?|数据范围|限制|(?:样例)?(?:说明|解释)|提示|子任务|评分)[：:]?$/.test(
        compactText(value),
    );

const isPlainInputHeading = (value: string): boolean =>
    /^(?:standard\s+)?input\s*[:：]?$/i.test(normalizedText(value)) ||
    /^输入[：:]?$/.test(compactText(value));

const isPlainOutputHeading = (value: string): boolean =>
    /^(?:standard\s+)?output\s*[:：]?$/i.test(normalizedText(value)) ||
    /^输出[：:]?$/.test(compactText(value));

const joinInline = (items: PdfSpan[]): string => {
    let result = '';
    let previous: PdfSpan | undefined;
    for (const item of [...items].sort((left, right) => left.x - right.x)) {
        if (previous) {
            const gap = item.x - (previous.x + Math.max(0, previous.width));
            if (
                gap >
                    Math.max(
                        1,
                        Math.max(item.height, previous.height) * 0.18,
                    ) &&
                !/\s$/.test(result) &&
                !/^\s/.test(item.text)
            ) {
                result += ' ';
            }
        }
        result += item.text;
        previous = item;
    }
    return result.replace(/[ \t]+/g, ' ').trim();
};

const joinClusters = (clusters: PdfCluster[]): string => {
    const ordered = [...clusters].sort((left, right) =>
        left.page !== right.page
            ? left.page - right.page
            : Math.abs(left.y - right.y) > 0.5
              ? right.y - left.y
              : left.x - right.x,
    );
    const lines: string[] = [];
    let row: PdfCluster[] = [];
    let page = -1;
    let y = Number.NaN;
    const flush = () => {
        if (row.length === 0) return;
        lines.push(
            row
                .sort((left, right) => left.x - right.x)
                .map((item) => item.text)
                .join(' ')
                .replace(/[ \t]+/g, ' ')
                .trimEnd(),
        );
        row = [];
    };
    for (const cluster of ordered) {
        if (
            cluster.page !== page ||
            !Number.isFinite(y) ||
            Math.abs(cluster.y - y) > 1.5
        ) {
            flush();
            page = cluster.page;
            y = cluster.y;
        }
        row.push(cluster);
    }
    flush();
    return lines.join('\n').trim();
};

const clusterRows = (spans: PdfSpan[]): PdfCluster[] => {
    const rows: PdfSpan[][] = [];
    // PDF.js emits wide whitespace spans between table columns. They must not
    // bridge the columns into one cluster; joinInline restores ordinary spaces.
    for (const span of spans
        .filter((item) => item.text.trim())
        .sort((left, right) =>
            left.page !== right.page
                ? left.page - right.page
                : Math.abs(left.y - right.y) > 0.5
                  ? right.y - left.y
                  : left.x - right.x,
        )) {
        const candidate = rows[rows.length - 1];
        const row =
            candidate?.[0]?.page === span.page &&
            Math.abs((candidate[0]?.y ?? 0) - span.y) <=
                Math.max(1.5, span.height * 0.25)
                ? candidate
                : undefined;
        if (row) row.push(span);
        else rows.push([span]);
    }
    return rows.flatMap((row) => {
        const ordered = row.sort((left, right) => left.x - right.x);
        const clusters: PdfSpan[][] = [];
        for (const span of ordered) {
            const current = clusters[clusters.length - 1];
            const previous = current?.[current.length - 1];
            const gap = previous
                ? span.x - (previous.x + Math.max(0, previous.width))
                : 0;
            if (
                !current ||
                gap >
                    Math.max(
                        24,
                        Math.max(span.height, previous?.height ?? 0) * 3,
                    )
            ) {
                clusters.push([span]);
            } else {
                current.push(span);
            }
        }
        return clusters.map((items) => {
            const first = items[0];
            const last = items[items.length - 1];
            return {
                page: first.page,
                x: first.x,
                y: first.y,
                width: Math.max(0, last.x + last.width - first.x),
                height: Math.max(...items.map((item) => item.height)),
                text: joinInline(items),
            };
        });
    });
};

const splitTableBodyRows = (body: PdfCluster[]): PdfCluster[][] => {
    if (body.length === 0) return [];
    const visualRows: PdfCluster[][] = [];
    for (const item of [...body].sort((left, right) =>
        Math.abs(left.y - right.y) > 0.5 ? right.y - left.y : left.x - right.x,
    )) {
        const current = visualRows[visualRows.length - 1];
        if (
            current &&
            Math.abs((current[0]?.y ?? 0) - item.y) <=
                Math.max(1.5, item.height * 0.25)
        ) {
            current.push(item);
        } else {
            visualRows.push([item]);
        }
    }
    if (visualRows.length < 2) return [body];
    const heights = body
        .map((item) => item.height)
        .filter((height) => height > 0)
        .sort((left, right) => left - right);
    const medianHeight = heights[Math.floor(heights.length / 2)] ?? 10;
    const groups: PdfCluster[][] = [[]];
    for (let index = 0; index < visualRows.length; index += 1) {
        const row = visualRows[index];
        if (index > 0) {
            const previousY = visualRows[index - 1][0]?.y ?? 0;
            const currentY = row[0]?.y ?? 0;
            // Lines inside one table cell normally use roughly 1.0-1.4 line
            // heights. A gap above 1.7 line heights indicates the next ruled
            // table row even though PDF text extraction omits the border.
            if (previousY - currentY > medianHeight * 1.7) groups.push([]);
        }
        groups[groups.length - 1].push(...row);
    }
    return groups.filter((group) => group.length > 0);
};

const sampleHeadingPairs = (clusters: PdfCluster[]) => {
    const inputs = clusters.filter(
        (item) => isSampleInput(item.text) || isPlainInputHeading(item.text),
    );
    const outputs = clusters.filter(
        (item) => isSampleOutput(item.text) || isPlainOutputHeading(item.text),
    );
    return inputs.flatMap((inputHeading) => {
        const outputHeading = outputs.find(
            (candidate) =>
                candidate.page === inputHeading.page &&
                candidate.x > inputHeading.x &&
                Math.abs(candidate.y - inputHeading.y) <=
                    Math.max(inputHeading.height, candidate.height, 3),
        );
        return outputHeading ? [{ inputHeading, outputHeading }] : [];
    });
};

const isInsideSampleBox = (item: PdfSpan, box: PdfSampleBox): boolean =>
    item.x >= box.left &&
    item.x < box.right &&
    item.y < box.edges[0] &&
    item.y > box.edges[box.edges.length - 1];

const findRuledSamples = (
    clusters: PdfCluster[],
    rulesByPage: ReadonlyMap<number, PdfRules>,
) => {
    const boxesByHeading = new Map<PdfCluster, PdfSampleBox>();
    const boxesByPage = new Map<number, PdfSampleBox[]>();
    const isInSample = (item: PdfCluster) =>
        boxesByPage.get(item.page)?.some((box) => isInsideSampleBox(item, box)) ??
        false;
    if (rulesByPage.size === 0) return { boxesByHeading, isInSample };
    for (const { inputHeading, outputHeading } of sampleHeadingPairs(clusters)) {
        const page = inputHeading.page;
        const rules = rulesByPage.get(page);
        if (!rules || isInSample(inputHeading) || isInSample(outputHeading))
            continue;
        const box = findPdfSampleBox(rules, inputHeading, outputHeading);
        if (!box) continue;
        boxesByHeading.set(inputHeading, box);
        const pageBoxes = boxesByPage.get(page);
        if (pageBoxes) pageBoxes.push(box);
        else boxesByPage.set(page, [box]);
    }
    return { boxesByHeading, isInSample };
};

type RuledSamples = ReturnType<typeof findRuledSamples>;

const readRuledSampleRows = (
    spans: PdfSpan[],
    page: number,
    box: PdfSampleBox,
): ParsedTest[] => {
    const body = spans.filter(
        (span) => span.page === page && isInsideSampleBox(span, box),
    );
    const readCell = (cell: PdfSpan[]) => joinClusters(clusterRows(cell));
    return box.edges.slice(1).flatMap((bottom, index) => {
        const row = body.filter(
            (span) => span.y > bottom && span.y < box.edges[index],
        );
        const input = readCell(row.filter((span) => span.x < box.divider));
        const output = readCell(row.filter((span) => span.x >= box.divider));
        return input || output ? [{ input, output }] : [];
    });
};

const parseSideBySideSamples = (
    clusters: PdfCluster[],
    spans: PdfSpan[],
    ruled: RuledSamples,
): ParsedTest[] => {
    const results: ParsedTest[] = [];
    const outsideTables = clusters.filter((item) => !ruled.isInSample(item));
    for (const { inputHeading, outputHeading } of sampleHeadingPairs(outsideTables)) {
        const box = ruled.boxesByHeading.get(inputHeading);
        if (box) {
            results.push(...readRuledSampleRows(spans, inputHeading.page, box));
            continue;
        }
        const splitX = (inputHeading.x + outputHeading.x) / 2;
        const nextHeading = outsideTables
            .filter(
                (candidate) =>
                    candidate.page === inputHeading.page &&
                    candidate.y < inputHeading.y - inputHeading.height &&
                    (isSectionHeading(candidate.text) ||
                        isSampleInput(candidate.text) ||
                        isPlainInputHeading(candidate.text)),
            )
            .sort((left, right) => right.y - left.y)[0];
        const bottom = nextHeading?.y ?? Number.NEGATIVE_INFINITY;
        const body = outsideTables.filter(
            (candidate) =>
                candidate.page === inputHeading.page &&
                candidate.y < inputHeading.y - inputHeading.height * 0.35 &&
                candidate.y > bottom + candidate.height * 0.35 &&
                candidate !== inputHeading &&
                candidate !== outputHeading,
        );
        for (const rowGroup of splitTableBodyRows(body)) {
            const input = joinClusters(
                rowGroup.filter((item) => item.x < splitX),
            );
            const output = joinClusters(
                rowGroup.filter((item) => item.x >= splitX),
            );
            if (input || output) results.push({ input, output });
        }
    }
    return results;
};

export const parsePdfSampleText = (value: string): ParsedTest[] => {
    const lines = value
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/\u00a0/g, ' ').trimEnd());
    const results: ParsedTest[] = [];
    let examples = false;
    const inputHeading = (line: string) =>
        isSampleInput(line) || (examples && isPlainInputHeading(line));
    const outputHeading = (line: string) =>
        isSampleOutput(line) || (examples && isPlainOutputHeading(line));
    for (let index = 0; index < lines.length; index += 1) {
        if (
            /^(?:samples?|examples?|样例|示例)\s*[:：]?$/i.test(
                normalizedText(lines[index]),
            )
        ) {
            examples = true;
            continue;
        }
        if (!inputHeading(lines[index])) {
            if (isSectionHeading(lines[index])) examples = false;
            continue;
        }
        const input: string[] = [];
        index += 1;
        while (index < lines.length && !outputHeading(lines[index])) {
            if (inputHeading(lines[index])) break;
            input.push(lines[index]);
            index += 1;
        }
        if (index >= lines.length || !outputHeading(lines[index])) {
            index -= 1;
            continue;
        }
        const output: string[] = [];
        index += 1;
        while (index < lines.length) {
            const heading = normalizedText(lines[index]);
            if (inputHeading(heading) || isSectionHeading(heading)) {
                index -= 1;
                break;
            }
            output.push(lines[index]);
            index += 1;
        }
        results.push({
            input: input.join('\n').trim(),
            output: output.join('\n').trim(),
        });
    }
    return results.filter((test) => test.input || test.output);
};

export type PdfSampleOptions = { problemIndex?: string };

const sampleSection = (
    clusters: PdfCluster[],
    options: PdfSampleOptions,
    ruled: RuledSamples,
) => {
    // ICPC statements can put a contest/problem label and a separate page
    // number on the same baseline, resembling a two-column sample row.
    const contestFooters = clusters.filter(
        (item) =>
            item.y < 60 &&
            !ruled.isInSample(item) &&
            /\bContest\s+Problem\s+[A-Z]\d*\s*[:：]\s*\S/i.test(item.text),
    );
    const content = clusters.filter((item) => {
        if (item.y >= 60 || ruled.isInSample(item)) return true;
        const text = normalizedText(item.text);
        if (
            /^Page\s+\d+(?:\s+(?:of|\/)\s*\d+)?$/i.test(text) ||
            /^第\d+页[，,]?共\d+页$/.test(compactText(text))
        ) return false;
        return !contestFooters.some((footer) =>
            item === footer || (
                /^\d+$/.test(text) && item.page === footer.page &&
                Math.abs(item.y - footer.y) <= 1.5 &&
                item.x >= footer.x + footer.width - 1.5
            ),
        );
    });
    if (!options.problemIndex) return { clusters: content, name: undefined };
    const heights = content
        .map((item) => item.height)
        .filter((height) => height > 0)
        .sort((a, b) => a - b);
    const bodyHeight = heights[Math.floor(heights.length / 2)] ?? 10;
    const headings = content.flatMap((item, position) => {
        if (ruled.isInSample(item)) return [];
        const title = normalizedText(item.text);
        const match =
            /^(?:Problem|Task)\s+([A-Z]\d*)(?=\s|[.：:\-]|$)\s*[.：:\-]?\s*(.*)$/i.exec(
                title,
            ) ??
            (item.height > bodyHeight * 1.1
                ? /^([A-Z]\d*)[.：:]\s+(.+)$/.exec(title)
                : null);
        return match
            ? [{ position, index: match[1].toUpperCase(), title: match[2] }]
            : [];
    });
    const selected = headings.find(
        (heading) => heading.index === options.problemIndex!.toUpperCase(),
    );
    if (!selected) {
        if (headings.length)
            throw new Error(
                `PDF 中未找到题目 ${options.problemIndex}，未导入其他题的样例。`,
            );
        return { clusters: content, name: undefined };
    }
    const end = headings.find(
        (heading) =>
            heading.position > selected.position &&
            heading.index !== selected.index,
    );
    return {
        clusters: content.slice(selected.position, end?.position),
        name: `${selected.index}. ${selected.title}`.trim(),
    };
};

const parseClusterSamples = (
    clusters: PdfCluster[],
    spans: PdfSpan[],
    ruled: RuledSamples,
): ParsedTest[] => {
    const sideBySide = parseSideBySideSamples(clusters, spans, ruled);
    if (sideBySide.length > 0) return sideBySide;
    return parsePdfSampleText(joinClusters(clusters));
};

export const parsePdfSampleLayout = (
    spans: PdfSpan[],
    options: PdfSampleOptions = {},
    rulesByPage: ReadonlyMap<number, PdfRules> = new Map(),
): ParsedTest[] => {
    const clusters = clusterRows(spans);
    const ruled = findRuledSamples(clusters, rulesByPage);
    const section = sampleSection(clusters, options, ruled);
    return parseClusterSamples(section.clusters, spans, ruled);
};

export type PdfSampleExtraction = {
    tests: ParsedTest[];
    pageCount: number;
    textItemCount: number;
    headingCandidates: string[];
    problemName?: string;
    timeLimit?: number;
    memoryLimit?: number;
};

export const extractPdfSampleResult = async (
    data: Uint8Array,
    options: PdfSampleOptions = {},
): Promise<PdfSampleExtraction> => {
    const loadingTask = getDocument({
        data,
        isEvalSupported: false,
        useSystemFonts: true,
    });
    const document = await loadingTask.promise;
    const spans: PdfSpan[] = [];
    try {
        const pages = Math.min(document.numPages, 150);
        for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
            const page = await document.getPage(pageNumber);
            const content = await page.getTextContent();
            for (const item of content.items) {
                if (!('str' in item) || !item.str) continue;
                spans.push({
                    page: pageNumber,
                    x: item.transform[4],
                    y: item.transform[5],
                    width: item.width,
                    height: item.height,
                    text: item.str,
                });
                if (spans.length > 500_000)
                    throw new Error('pdf_statement_too_complex');
            }
        }
        const clusters = clusterRows(spans);
        const samplePages = new Set(
            sampleHeadingPairs(clusters).map(({ inputHeading }) => inputHeading.page),
        );
        const rulesByPage = new Map<number, PdfRules>();
        for (const page of samplePages) {
            try {
                const pdfPage = await document.getPage(page);
                rulesByPage.set(page, await readPdfRules(pdfPage));
            } catch {
                // A malformed drawing should not prevent text-based import.
            }
        }
        const ruled = findRuledSamples(clusters, rulesByPage);
        const section = sampleSection(clusters, options, ruled);
        const header = joinClusters(section.clusters).split('\n').slice(0, 16);
        const time = header.find((line) =>
            /^(?:time\s*limit|时间限制)\s*[:：]/i.test(line),
        );
        const memory = header.find((line) =>
            /^(?:memory\s*limit|(?:内存|空间)限制)\s*[:：]/i.test(line),
        );
        const headingCandidates = section.clusters
            .map((item) => normalizedText(item.text))
            .filter((value) =>
                /sample|example|input|output|样例|输入|输出/i.test(value),
            )
            .slice(0, 12)
            .map((value) => value.slice(0, 80));
        return {
            tests: parseClusterSamples(section.clusters, spans, ruled),
            problemName: section.name,
            timeLimit: time ? parseTimeLimit(time) : undefined,
            memoryLimit: memory ? parseMemoryLimit(memory) : undefined,
            pageCount: document.numPages,
            textItemCount: spans.length,
            headingCandidates,
        };
    } finally {
        await document.destroy();
    }
};

export const extractPdfSamples = async (
    data: Uint8Array,
): Promise<ParsedTest[]> => (await extractPdfSampleResult(data)).tests;
