import { identifyParseProblem } from '@cph/protocol';

const codeforcesHost = (hostname: string): boolean =>
    /^(?:[^.]+\.)*codeforces\.(?:com|net)$/.test(hostname) ||
    hostname === 'codeforc.es';

export const allowedPdfStatementUrl = (pdf: URL, page: URL): boolean => {
    if (pdf.protocol !== 'https:') return false;
    if (page.hostname === 'qoj.ac' || page.hostname.endsWith('.qoj.ac'))
        return pdf.hostname === 'qoj.ac' || pdf.hostname.endsWith('.qoj.ac');
    return codeforcesHost(page.hostname) && codeforcesHost(pdf.hostname);
};

/** A Gym problem can redirect to its contest's shared attachments page. */
export const parserPageUrl = (current: URL, requested: unknown): URL => {
    if (typeof requested !== 'string') return current;
    let source: URL;
    try {
        source = new URL(requested);
    } catch {
        return current;
    }
    const identity = identifyParseProblem(source.href);
    const contestId = /^\/(?:gym|contest)\/(\d+)\/attachments(?:\/|$)/i.exec(
        current.pathname,
    )?.[1];
    return codeforcesHost(current.hostname) &&
        codeforcesHost(source.hostname) &&
        source.protocol === 'https:' &&
        identity?.oj === 'codeforces' &&
        contestId === identity.contestId
        ? source
        : current;
};
