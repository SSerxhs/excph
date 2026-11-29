import { identifyParseProblem } from '@cph/protocol';
import type { Problem } from './types';
import { applyProblemIndexCase, codeforcesNameFromUrl, toPascalCase } from './utilsPure';
import type { ProblemIndexCase } from './utilsPure';

export type FileNamePart = 'contest' | 'index' | 'title';
export type FileNameSite = 'codeforces' | 'atcoder' | 'luogu' | 'other';
export type FileNameComposition =
    | 'contest'
    | 'index'
    | 'title'
    | 'contest-index'
    | 'contest-title'
    | 'index-title'
    | 'contest-index-title';

export const fileNameSettings = {
    codeforces: 'general.codeforcesFileNameParts',
    atcoder: 'general.atCoderFileNameParts',
    luogu: 'general.luoguFileNameParts',
    other: 'general.otherFileNameParts',
} as const;

export const problemIndexCaseSettings = {
    codeforces: 'general.codeforcesProblemIndexCase',
    atcoder: 'general.atCoderProblemIndexCase',
    luogu: 'general.luoguProblemIndexCase',
    other: 'general.otherProblemIndexCase',
} as const;

type IndexCaseLayers = {
    globalValue?: unknown;
    workspaceValue?: unknown;
    workspaceFolderValue?: unknown;
};

/** Preserve old settings at each scope until that site's value is set. */
export const resolveProblemIndexCase = (
    current: IndexCaseLayers | undefined,
    legacy: IndexCaseLayers | undefined,
): ProblemIndexCase => {
    for (const level of [
        'workspaceFolderValue', 'workspaceValue', 'globalValue',
    ] as const) {
        const value = current?.[level] ?? legacy?.[level];
        if (value === 'upper' || value === 'lower' || value === 'preserve')
            return value;
    }
    return 'preserve';
};

export type FileNameComponents = {
    contest?: string;
    index?: string;
    title: string;
};

export const fileNameExamples: Record<FileNameSite, FileNameComponents> = {
    codeforces: { contest: '4', index: 'A', title: 'name' },
    atcoder: { contest: 'abc311', index: 'a', title: 'name' },
    luogu: { index: 'P1000', title: 'name' },
    other: { index: 'A', title: 'name' },
};

export const fileNameSite = (problem: Pick<Problem, 'url' | 'cph'>): FileNameSite => {
    const oj = identifyParseProblem(problem.url)?.oj ?? problem.cph?.oj;
    if (!oj) {
        try {
            const host = new URL(problem.url).hostname;
            if (host === 'codeforces.com' || host.endsWith('.codeforces.com')) return 'codeforces';
        } catch { /* Unknown URLs use the generic naming preferences. */ }
    }
    return oj === 'codeforces' || oj === 'atcoder' || oj === 'luogu'
        ? oj
        : 'other';
};

export const fileNameComponents = (
    problem: Pick<Problem, 'name' | 'url' | 'cph'>,
): FileNameComponents => {
    const identity = identifyParseProblem(problem.url) ?? problem.cph;
    let contest = identity?.contestId;
    let index = identity?.index;
    if (!identity && fileNameSite(problem) === 'codeforces') {
        index = codeforcesNameFromUrl(problem.url, 'ultraShort');
        const full = codeforcesNameFromUrl(problem.url, 'short');
        contest = full && index ? full.slice(0, -index.length) : undefined;
    }
    // AtCoder task IDs can use a different prefix from their contest ID.
    if (identity?.oj === 'atcoder') {
        const task = identity.problemId;
        const separator = task.lastIndexOf('_');
        if (separator >= 0) {
            contest = task.slice(0, separator).replace(/_/g, '');
            index = task.slice(separator + 1);
        }
    }
    index ??= problem.name.match(/^([A-Za-z]\d*|\d+)\s*[-.、:：]\s+/)?.[1];
    let title = problem.name;
    if (index) {
        const escaped = index.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        title = title.replace(
            new RegExp(`^${escaped}(?:\\s*[-.、:：]\\s*|\\s+)`, 'i'),
            '',
        );
    }
    return { contest, index, title: title || problem.name };
};

const safePart = (value: string): string =>
    value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '');

/** Compose identifiers first, then the title; never modify the source problem. */
export const composeFileName = (
    components: FileNameComponents,
    composition: string,
    indexCase: ProblemIndexCase,
    wordRegex: string,
    extension = 'cpp',
): string => {
    const parts = new Set(composition.split('-'));
    const contest = parts.has('contest') ? safePart(components.contest ?? '') : '';
    const index = parts.has('index')
        ? safePart(applyProblemIndexCase(components.index ?? '', indexCase))
        : '';
    const titleWords = parts.has('title')
        ? components.title.match(new RegExp(wordRegex, 'gu'))
        : null;
    const title = parts.has('title')
        ? safePart(titleWords?.filter(Boolean).join('_') || components.title)
        : '';
    const prefix = contest + index;
    let base = [prefix, title].filter(Boolean).join('_');
    // Missing IDs or a regex matching no usable text must not create an empty name.
    if (!base) base = safePart(components.title) || 'problem';
    if (extension === 'java') {
        const javaPart = (value: string) => value.replace(/[^\p{L}\p{N}_$]/gu, '_');
        base = javaPart(prefix) + (title ? toPascalCase(javaPart(title)) : '');
        if (!base) base = toPascalCase(javaPart(components.title)) || 'Problem';
        if (/^\d/.test(base)) base = `Problem${base}`;
    }
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) base = `_${base}`;
    return `${base}.${extension}`;
};

export const legacyFileNameComposition = (
    site: FileNameSite,
    style: unknown,
    includeIndex: boolean,
): FileNameComposition => {
    if (site === 'luogu' && style === true) return 'index';
    if (site === 'codeforces' || site === 'atcoder') {
        if (style === 'short') return 'contest-index';
        if (style === 'ultraShort') return 'index';
    }
    return includeIndex ? 'index-title' : 'title';
};
