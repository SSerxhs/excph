// Pure javascript utilities, that don't use VS Code API.
// They can still use VS Code type definitions.

export const words_in_text = function (text: string, wordRegex: string) {
    const regex = new RegExp(wordRegex, 'gu');
    return text.match(regex);
};

export type ProblemFileNameStyle = 'long' | 'short' | 'ultraShort';
export type ProblemIndexCase = 'preserve' | 'upper' | 'lower';

export const applyProblemIndexCase = (
    index: string,
    indexCase: ProblemIndexCase,
): string => {
    if (indexCase === 'upper') return index.toUpperCase();
    if (indexCase === 'lower') return index.toLowerCase();
    return index;
};

export const formatLeadingProblemIndex = (
    words: readonly string[],
    problemIndex: string | undefined,
    indexCase: ProblemIndexCase,
): { words: string[]; formattedIndex?: string } => {
    const formattedWords = [...words];
    if (
        !problemIndex ||
        formattedWords[0]?.toLocaleLowerCase() !==
            problemIndex.toLocaleLowerCase()
    ) {
        return { words: formattedWords };
    }
    const formattedIndex = applyProblemIndexCase(formattedWords[0], indexCase);
    formattedWords[0] = formattedIndex;
    return { words: formattedWords, formattedIndex };
};

export const codeforcesNameFromUrl = (
    problemUrl: string,
    style: Exclude<ProblemFileNameStyle, 'long'>,
    indexCase: ProblemIndexCase = 'preserve',
): string | undefined => {
    const match = problemUrl.match(
        /\/(?:contest|gym)\/(\d+)\/problem\/([\w-]+)|\/problemset\/(?:problem|gymProblem)\/(\d+)\/([\w-]+)|\/problemsets\/acmsguru\/problem\/(\d+)\/([\w-]+)/,
    );
    const contestId = match?.[1] ?? match?.[3] ?? match?.[5];
    const index = match?.[2] ?? match?.[4] ?? match?.[6];
    if (!contestId || !index) return undefined;
    const formattedIndex = applyProblemIndexCase(index, indexCase);
    return style === 'ultraShort'
        ? formattedIndex
        : `${contestId}${formattedIndex}`;
};

export const atCoderNameFromUrl = (
    problemUrl: string,
    style: Exclude<ProblemFileNameStyle, 'long'>,
    indexCase: ProblemIndexCase = 'preserve',
): string | undefined => {
    try {
        const taskId = new URL(problemUrl).pathname.match(
            /\/tasks\/([^/]+)\/?$/,
        )?.[1];
        if (!taskId) return undefined;
        const separator = taskId.lastIndexOf('_');
        const prefix = separator >= 0 ? taskId.slice(0, separator + 1) : '';
        const index = separator >= 0 ? taskId.slice(separator + 1) : taskId;
        const formattedIndex = applyProblemIndexCase(index, indexCase);
        if (style === 'ultraShort') {
            return formattedIndex || undefined;
        }
        return `${prefix.replace(/_/g, '')}${formattedIndex}`;
    } catch {
        return undefined;
    }
};

/**
 * Converts a string with underscores to PascalCase.
 * Example: "two_sum" -> "TwoSum", "hello_world_123" -> "HelloWorld123"
 * If the result starts with a digit, prefixes with "Problem" (Java class names can't start with numbers).
 * @param input The input string with underscores.
 * @returns PascalCase string without underscores, valid as a Java class name.
 */
export const toPascalCase = (input: string): string => {
    const result = input
        .split('_')
        .map((word) => {
            if (word.length === 0) return '';
            // Check if the word is all digits - keep as is
            if (/^\d+$/.test(word)) return word;
            return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
        })
        .join('');

    // Java class names cannot start with a number
    if (/^\d/.test(result)) {
        return 'Problem' + result;
    }

    return result;
};

/**
 * Converts a string to an ASCII-safe filename.
 * Non-ASCII characters are replaced with their Unicode code point in hexadecimal format.
 * @param input The input string to convert.
 * @returns An ASCII-safe filename.
 */
export const toAsciiFilename = (input: string): string => {
    return Array.from(input)
        .map((char) => {
            const code = char.charCodeAt(0);
            return code < 128
                ? char
                : `_u${code.toString(16).padStart(4, '0')}`;
        })
        .join('');
};

export const resolveLanguageCreationOptions = (
    configured: string[],
    fallback: string[],
    supported: ReadonlySet<string>,
): { automatic?: string; choices: string[] } => {
    const valid = (values: string[]) =>
        [...new Set(values)].filter((language) => supported.has(language));
    const selected = valid(configured);
    if (selected.length === 1)
        return { automatic: selected[0], choices: selected };
    return {
        choices: selected.length > 1 ? selected : valid(fallback),
    };
};

export const reorderById = <T extends { id: number }>(
    items: readonly T[],
    sourceId: number,
    targetId: number,
    after: boolean,
): T[] => {
    if (sourceId === targetId) return [...items];
    const source = items.find((item) => item.id === sourceId);
    if (!source || !items.some((item) => item.id === targetId))
        return [...items];
    const remaining = items.filter((item) => item.id !== sourceId);
    const targetIndex = remaining.findIndex((item) => item.id === targetId);
    remaining.splice(targetIndex + (after ? 1 : 0), 0, source);
    return remaining;
};

/** Serializes a value for use as an expression inside an HTML script element. */
export const serializeForInlineScript = (value: unknown): string => {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new TypeError('Cannot serialize value for an inline script');
    }

    return serialized
        .replace(/&/g, '\\u0026')
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
};
