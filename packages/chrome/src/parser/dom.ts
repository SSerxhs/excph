export const text = (
    document: ParentNode,
    ...selectors: string[]
): string | undefined => {
    for (const selector of selectors) {
        const value = document.querySelector(selector)?.textContent?.trim();
        if (value) return value;
    }
    return undefined;
};

export const parseTimeLimit = (value: string | undefined): number => {
    if (!value) return 1000;
    const matches = [
        ...value.matchAll(
            /([0-9]+(?:\.[0-9]+)?)\s*(milliseconds?|msecs?|ms|seconds?|secs?|s|毫秒|秒)(?:\b|(?=[^a-z]|$))/gi,
        ),
    ];
    const limits = matches.map((match) => {
        const amount = Number(match[1]);
        return /^(?:m|毫秒)/i.test(match[2]) ? amount : amount * 1000;
    });
    return limits.length > 0 ? Math.round(Math.max(...limits)) : 1000;
};

export const parseMemoryLimit = (value: string | undefined): number => {
    if (!value) return 1024;
    const matches = [
        ...value.matchAll(
            /([0-9]+(?:\.[0-9]+)?)\s*(gibibytes?|gigabytes?|gib|gb|mebibytes?|megabytes?|mib|mb|kibibytes?|kilobytes?|kib|kb)\b/gi,
        ),
    ];
    const limits = matches.map((match) => {
        const amount = Number(match[1]);
        const unit = match[2].toLowerCase();
        if (unit.startsWith('g')) return amount * 1024;
        if (unit.startsWith('k')) return amount / 1024;
        return amount;
    });
    return limits.length > 0 ? Math.floor(Math.max(...limits)) : 1024;
};

export const sampleNodeText = (element: Element): string => {
    if (!element.querySelector('br')) return element.textContent ?? '';
    const clone = element.cloneNode(true) as Element;
    for (const br of Array.from(clone.querySelectorAll('br'))) br.replaceWith('\n');
    return clone.textContent ?? '';
};

// A lone <br> inside a rendered line is an empty-line placeholder. The
// separator between line containers already supplies its newline.
export const sampleLineText = (element: Element): string =>
    element.children.length === 1 && element.firstElementChild?.tagName === 'BR' && !element.textContent
        ? '' : sampleNodeText(element);

export const preText = (element: Element): string => {
    const lines = element.querySelectorAll('.test-example-line');
    if (lines.length > 0) {
        return Array.from(lines)
            .map(sampleLineText)
            .join('\n');
    }
    const codeMirrorLines = element.querySelectorAll('.cm-line');
    if (codeMirrorLines.length > 0) {
        return Array.from(codeMirrorLines)
            .map((line) => line.textContent ?? '')
            .join('\n');
    }
    return sampleNodeText(element).replace(/^\n|\n$/g, '');
};

export const pairTests = (
    inputs: Iterable<Element>,
    outputs: Iterable<Element>,
): Array<{ input: string; output: string }> => {
    const left = Array.from(inputs);
    const right = Array.from(outputs);
    return left
        .slice(0, Math.min(left.length, right.length))
        .map((node, index) => ({
            input: preText(node),
            output: preText(right[index]),
        }));
};

export const elementsAfterHeadings = (
    root: ParentNode,
    pattern: RegExp,
    options: { acceptImmediateContainer?: boolean } = {},
): Element[] => {
    const results: Element[] = [];
    const seen = new Set<Element>();
    for (const heading of root.querySelectorAll(
        'h1, h2, h3, h4, h5, h6, strong, b, p',
    )) {
        if (!pattern.test(heading.textContent?.trim() ?? '')) continue;
        // PTA commonly renders `<p><strong>输入样例：</strong></p>` and puts
        // the actual `<pre>` inside the following highlighted-code wrapper.
        const anchor =
            /^(?:STRONG|B)$/.test(heading.tagName) &&
            heading.parentElement?.tagName === 'P'
                ? heading.parentElement
                : heading;
        let candidate = anchor.nextElementSibling;
        let immediate = true;
        while (candidate) {
            if (/^H[1-6]$/.test(candidate.tagName)) break;
            const pre =
                candidate.tagName === 'PRE'
                    ? candidate
                    : candidate.querySelector('pre');
            if (pre) {
                if (!seen.has(pre)) {
                    seen.add(pre);
                    results.push(pre);
                }
                break;
            }
            if (
                immediate &&
                options.acceptImmediateContainer &&
                candidate.tagName === 'DIV'
            ) {
                if (!seen.has(candidate)) {
                    seen.add(candidate);
                    results.push(candidate);
                }
                break;
            }
            immediate = false;
            candidate = candidate.nextElementSibling;
        }
    }
    return results;
};

export const elementsInsideExampleSections = (
    root: ParentNode,
    childPattern: RegExp,
): Element[] => {
    const headingLevel = (element: Element): number | undefined => {
        const match = element.tagName.match(/^H([1-6])$/);
        return match ? Number(match[1]) : undefined;
    };
    const results: Element[] = [];
    for (const parent of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
        if (
            !/^(?:examples?|samples?|样例)\s*[:：]?$/i.test(
                parent.textContent?.trim() ?? '',
            )
        )
            continue;
        const parentLevel = headingLevel(parent) ?? 6;
        let node = parent.nextElementSibling;
        while (node) {
            const level = headingLevel(node);
            if (level !== undefined && level <= parentLevel) break;
            if (
                level !== undefined &&
                level > parentLevel &&
                childPattern.test(node.textContent?.trim() ?? '')
            ) {
                let candidate = node.nextElementSibling;
                while (candidate && headingLevel(candidate) === undefined) {
                    const pre =
                        candidate.tagName === 'PRE'
                            ? candidate
                            : candidate.querySelector('pre');
                    if (pre) {
                        results.push(pre);
                        break;
                    }
                    candidate = candidate.nextElementSibling;
                }
            }
            node = node.nextElementSibling;
        }
    }
    return results;
};

export const taskClassName = (name: string): string => {
    const value = name
        .normalize('NFKD')
        .replace(/[^a-zA-Z0-9]+(.)/g, (_, next: string) => next.toUpperCase())
        .replace(/^[^a-zA-Z]+/, '');
    return value || 'Task';
};
