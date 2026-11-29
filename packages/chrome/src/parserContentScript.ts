import { identifyParseProblem, type ParsedTask } from '@cph/protocol';
import {
    findPdfStatementUrl,
    parseCurrentTask,
    parseCurrentTaskWithOptions,
} from './parser';
import { fetchCodeChefTask } from './parser/codechef';
import { fetchNowcoderPracticeTask } from './parser/nowcoder';
import { fetchVirtualJudgeTask } from './parser/virtualjudge';
import { extractOutputFormat } from './parser/outputFormat';
import { parserPageUrl } from './parser/pdfUrl';

const withOutputFormat = (task: ParsedTask): ParsedTask => {
    try {
        const outputFormat = extractOutputFormat(document, new URL(location.href));
        if (outputFormat && !task.outputFormat) task.outputFormat = outputFormat;
    } catch {
        // Optional enrichment never changes an otherwise successful API import.
    }
    return task;
};

const safeParserDiagnostic = (): string => {
    const markers = Array.from(
        document.querySelectorAll('h1, h2, h3, h4, h5, h6, strong, b, p'),
    )
        .filter((element) =>
            /(?:sample|example|样例|输入|输出)/i.test(
                element.textContent?.trim() ?? '',
            ),
        )
        .slice(0, 6)
        .map((element) => {
            const parent =
                /^(?:STRONG|B)$/.test(element.tagName) &&
                element.parentElement?.tagName === 'P'
                    ? element.parentElement
                    : element;
            const next = parent.nextElementSibling;
            return {
                tag: element.tagName,
                label: (element.textContent ?? '').trim().slice(0, 32),
                next: next?.tagName,
                nextHasPre: Boolean(next?.querySelector('pre')),
            };
        });
    const roots = [
        '.rendered-markdown',
        '[class*="generalProblemBody"]',
        '[class*="problemBody"]',
        '.problem-body',
    ].filter((selector) => document.querySelector(selector));
    return JSON.stringify({
        title: Boolean(
            document.querySelector(
                '.problem-title, .text-darkest.font-bold.text-lg, [data-e2e="problem-title"], main h1',
            ),
        ),
        pre: document.querySelectorAll('pre').length,
        code: document.querySelectorAll('code').length,
        roots,
        markers,
    }).slice(0, 700);
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type !== 'cph-parse-task') return false;
    const url = parserPageUrl(new URL(location.href), message.problemUrl);
    try {
        const identity = identifyParseProblem(url.href);
        if (!identity) {
            sendResponse({
                ok: false,
                error: '当前页面不是受支持的题目地址。',
            });
            return false;
        }
        if (identity.oj === 'codechef') {
            void fetchCodeChefTask(new URL(location.href))
                .then((task) => sendResponse({ ok: true, task: withOutputFormat(task) }))
                .catch((error) =>
                    sendResponse({
                        ok: false,
                        error:
                            error instanceof Error
                                ? error.message
                                : String(error),
                    }),
                );
            return true;
        }
        if (
            identity.oj === 'nowcoder' &&
            /^(?:www\.)?nowcoder\.com$/i.test(location.hostname)
        ) {
            void fetchNowcoderPracticeTask(new URL(location.href))
                .then((task) => sendResponse({ ok: true, task: withOutputFormat(task) }))
                .catch((error) =>
                    sendResponse({
                        ok: false,
                        error:
                            error instanceof Error
                                ? error.message
                                : String(error),
                    }),
                );
            return true;
        }
        if (identity.oj === 'virtualjudge') {
            void fetchVirtualJudgeTask(new URL(location.href))
                .then((task) => sendResponse({ ok: true, task: withOutputFormat(task) }))
                .catch((error) =>
                    sendResponse({
                        ok: false,
                        error:
                            error instanceof Error
                                ? error.message
                                : String(error),
                    }),
                );
            return true;
        }
        sendResponse({
            ok: true,
            task: parseCurrentTask(document, url),
        });
    } catch (error) {
        if (['qoj', 'codeforces'].includes(identifyParseProblem(url.href)?.oj ?? '')) {
            const pdfUrl = findPdfStatementUrl(document, url);
            if (pdfUrl) {
                try {
                    sendResponse({
                        ok: false,
                        error: 'pdf_statement',
                        pdfUrl,
                        pdfMetadata: identifyParseProblem(url.href)?.oj === 'codeforces' &&
                            !document.querySelector('.problem-statement'),
                        task: parseCurrentTaskWithOptions(document, url, {
                            allowEmptyTests: true,
                        }),
                    });
                    return false;
                } catch {
                    // Return the original parser error below. It contains the
                    // more useful page-structure stage.
                }
            }
        }
        sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            diagnostic: safeParserDiagnostic(),
        });
    }
    return false;
});
