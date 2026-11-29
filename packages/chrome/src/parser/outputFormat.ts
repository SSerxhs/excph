import { outputFormatText } from '@cph/protocol';

const outputHeading = /^(?:output(?:\s+(?:format|specification))?|输出(?:格式|描述|说明)?|出力)\s*[:：]?$/i;
const headings = 'h1, h2, h3, h4, h5, h6, .panel_title, .ui.large.header';
const samples = '.sample, .sample-test, .io-sample, .question-oi, .vjudge_sample, .js-sample-io, code[class*="language-input"], code[class*="language-output"]';

/** Read one section without evaluating scripts or counting rendered math twice. */
export const outputSectionText = (source: Element): string | undefined => {
    if ((source.textContent?.length ?? 0) > 65536 || source.querySelectorAll('*').length > 4096) return;
    const clone = source.cloneNode(true) as Element;
    // Nowcoder publishes equations as images. Read the source TeX locally;
    // never fetch an image or guess a formula from its rendered appearance.
    for (const image of Array.from(clone.querySelectorAll('img'))) {
        const url = new URL(image.getAttribute('src') ?? '', 'https://invalid.local');
        const tex = /(^|\.)nowcoder\.com$/i.test(url.hostname) && url.pathname === '/equation'
            ? url.searchParams.get('tex')?.trim() : undefined;
        const alt = image.getAttribute('alt')?.trim();
        if (!tex || tex.length > 8192 || (alt && alt.replace(/\s/g, '') !== tex.replace(/\s/g, ''))) return;
        image.replaceWith(` ${tex} `);
    }
    for (const math of Array.from(clone.querySelectorAll('.katex, mjx-container, .MathJax, .MathJax_SVG, math'))) {
        if (!clone.contains(math)) continue;
        const title = math.getAttribute('title')?.trim();
        const copy = math.querySelector('span.copy')?.textContent?.trim();
        const copiedTex = math.tagName.toLowerCase() === 'mjx-container' && title && copy &&
            title.replace(/\s/g, '') === copy.replace(/\s/g, '') ? copy : undefined;
        const tex = math.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? copiedTex;
        if (tex) math.replaceWith(` ${tex} `);
        else if (math.nextElementSibling?.matches('script[type^="math/tex"]')) math.remove();
        else return;
    }
    for (const script of Array.from(clone.querySelectorAll('script'))) {
        if (/^math\/tex(?:;|$)/i.test(script.getAttribute('type') ?? '')) script.replaceWith(` ${script.textContent ?? ''} `);
        else script.remove();
    }
    for (const sup of Array.from(clone.querySelectorAll('sup'))) sup.replaceWith(`^{${sup.textContent ?? ''}}`);
    for (const ignored of Array.from(clone.querySelectorAll('style, noscript, .MathJax_Preview, .section-title'))) ignored.remove();
    for (const block of Array.from(clone.querySelectorAll('p, div, li, br, h1, h2, h3, h4'))) block.append(' ');
    return outputFormatText(clone.textContent);
};

export const outputHeadingSection = (root: Element): string | undefined => {
    const all = Array.from(root.querySelectorAll(headings));
    if (all.length > 512) return;
    const level = (heading: Element) => /^H[1-6]$/.test(heading.tagName) ? Number(heading.tagName[1]) : 0;
    const inSampleSection = (index: number) => {
        let rank = level(all[index]);
        for (let previous = index - 1; previous >= 0; previous--) {
            const ancestorRank = level(all[previous]);
            if (ancestorRank < rank) {
                if (/^(?:samples?|examples?|样例|示例|入力例|出力例)/i.test(all[previous].textContent?.trim() ?? '')) return true;
                rank = ancestorRank;
            }
        }
        return false;
    };
    const matches = all.filter((heading, index) => !heading.closest(samples) &&
        !inSampleSection(index) && outputHeading.test(heading.textContent?.trim() ?? ''));
    if (matches.length !== 1) return;
    const heading = matches[0];
    const section = root.ownerDocument.createElement('div');
    let count = 0;
    let size = 0;
    const append = (node: Node, parent: Node): boolean => {
        if (++count > 4096 || (size += node.nodeType === 3 ? node.textContent?.length ?? 0 : 0) > 65536) throw new Error('optional_section_too_large');
        if (node.nodeType === 1 && (node as Element).matches(`${headings}, ${samples}`)) return true;
        const copy = node.cloneNode(false);
        parent.appendChild(copy);
        for (const child of Array.from(node.childNodes)) if (append(child, copy)) return true;
        return false;
    };
    const after = (node: Node): Node | null => {
        let cursor = node;
        while (cursor !== root) {
            if (cursor.nextSibling) return cursor.nextSibling;
            if (!cursor.parentNode) return null;
            cursor = cursor.parentNode;
        }
        return null;
    };
    let next = after(heading);
    while (next) {
        if (append(next, section)) break;
        next = after(next);
    }
    return outputSectionText(section);
};

/** Structured API fields may contain HTML, but remain optional evidence. */
export const outputFormatFromHtml = (value: unknown, wholeStatement = false): string | undefined => {
    try {
        if (typeof value !== 'string' || !value.trim() || value.length > 65536) return;
        const document = new DOMParser().parseFromString(`<!doctype html><html><body>${value}</body></html>`, 'text/html');
        return wholeStatement ? outputHeadingSection(document.body) : outputSectionText(document.body);
    } catch {
        return;
    }
};

/** Optional extraction is isolated from the mandatory title/sample parser. */
export const extractOutputFormat = (document: Document, url: URL): string | undefined => {
    try {
        const cf = document.querySelector('.problem-statement .output-specification');
        if (cf) return outputSectionText(cf);
        const atcoder = document.querySelector('#task-statement');
        if (atcoder) {
            const root = (url.searchParams.get('lang') === 'ja' ? atcoder.querySelector('.lang-ja') : atcoder.querySelector('.lang-en')) ?? atcoder.querySelector('.lang-en, .lang-ja') ?? atcoder;
            return outputHeadingSection(root);
        }
        const context = document.querySelector('#lentille-context')?.textContent;
        if (context && context.length <= 4 * 1024 * 1024) {
            const problem = JSON.parse(context)?.data?.problem;
            const text = outputFormatText(problem?.content?.outputFormat);
            if (text) return text;
        }
        const root = document.querySelector('.subject-describe, .problembody, .problem-content, #problem-content, .problem-statement, .question-content, [class*="_leftContainer_"], .rendered-markdown, article') ??
            (url.hostname === 'acm.hdu.edu.cn' ? document.body : undefined);
        return root ? outputHeadingSection(root) : undefined;
    } catch {
        return;
    }
};
