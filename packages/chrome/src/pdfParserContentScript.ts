import { extractPdfSampleResult } from './parser/pdf';
import { allowedPdfStatementUrl } from './parser/pdfUrl';

declare global {
    var __cphPdfParserInstalled: boolean | undefined;
}

const parsePdf = async (
    rawUrl: string,
    problemIndex?: string,
): Promise<
    | {
          ok: true;
          tests: Array<{ input: string; output: string }>;
          name?: string;
          timeLimit?: number;
          memoryLimit?: number;
      }
    | { ok: false; error: string }
> => {
    const pdfUrl = new URL(rawUrl, location.href);
    if (!allowedPdfStatementUrl(pdfUrl, new URL(location.href))) {
        return {
            ok: false,
            error: 'PDF 题面地址不属于当前评测网站，已停止下载。',
        };
    }
    const response = await fetch(pdfUrl, {
        credentials: 'include',
        cache: 'no-store',
    });
    if (!response.ok) {
        return {
            ok: false,
            error: `PDF 题面下载失败（HTTP ${response.status}）。`,
        };
    }
    const maxBytes = 32 * 1024 * 1024;
    const declaredLength = Number(response.headers.get('content-length') ?? 0);
    if (declaredLength > maxBytes) {
        return { ok: false, error: 'PDF 题面超过 32 MiB，已停止解析。' };
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
        return { ok: false, error: 'PDF 题面超过 32 MiB，已停止解析。' };
    }
    const data = new Uint8Array(buffer);
    const signature = new TextDecoder('ascii').decode(data.slice(0, 5));
    if (signature !== '%PDF-') {
        return {
            ok: false,
            error: '网站返回的不是 PDF；请确认已经登录且题面可以在当前标签页中打开。',
        };
    }
    const extracted = await extractPdfSampleResult(data, { problemIndex });
    if (extracted.tests.length === 0) {
        const candidates = extracted.headingCandidates.join(' | ');
        return {
            ok: false,
            error:
                extracted.textItemCount === 0
                    ? `PDF 共 ${extracted.pageCount} 页但没有文字层；扫描图片暂不支持 OCR。`
                    : `PDF 文字层包含 ${extracted.textItemCount} 个文本项，但没有识别到成对样例${candidates ? `；标题候选：${candidates}` : '，且未发现样例标题'}。`,
        };
    }
    return {
        ok: true,
        tests: extracted.tests,
        name: extracted.problemName,
        timeLimit: extracted.timeLimit,
        memoryLimit: extracted.memoryLimit,
    };
};

if (!globalThis.__cphPdfParserInstalled) {
    globalThis.__cphPdfParserInstalled = true;
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message.type !== 'cph-parse-pdf-statement') return false;
        void parsePdf(
            String(message.pdfUrl ?? ''),
            typeof message.problemIndex === 'string'
                ? message.problemIndex
                : undefined,
        )
            .then(sendResponse)
            .catch((error) =>
                sendResponse({
                    ok: false,
                    error:
                        error instanceof Error
                            ? `PDF 解析失败：${error.message}`
                            : 'PDF 解析失败。',
                }),
            );
        return true;
    });
}
