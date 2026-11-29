import { createReadStream } from 'fs';
import type { LocalRun } from '../localRunController';
import {
    runBuiltinChecker,
    type BuiltinCheckerId,
    type BuiltinCheckerResult,
} from '../builtinCheckers';
import { runNativeFileChecker } from './nativeFileChecker';

export type CheckerOutput = { file: string } | { text: string };
type Cancellation = { stopped: boolean };
class ComparisonCancelled extends Error {}

const checkCancellation = (state: Cancellation) => {
    if (state.stopped) throw new ComparisonCancelled();
};

async function* textChunks(source: CheckerOutput, state: Cancellation) {
    if ('text' in source) {
        checkCancellation(state);
        yield source.text;
        return;
    }
    const stream = createReadStream(source.file, { encoding: 'utf8' });
    try {
        for await (const chunk of stream) {
            checkCancellation(state);
            yield chunk as string;
        }
    } finally {
        stream.destroy();
    }
}

async function* normalizedChunks(source: CheckerOutput, state: Cancellation) {
    let previousCarriageReturn = false;
    for await (let chunk of textChunks(source, state)) {
        if (previousCarriageReturn && chunk.startsWith('\n')) {
            chunk = chunk.slice(1);
            previousCarriageReturn = false;
        }
        if (!chunk) continue;
        previousCarriageReturn = chunk.endsWith('\r');
        yield chunk.replace(/\r\n?/g, '\n');
    }
}

async function* lines(source: CheckerOutput, state: Cancellation) {
    let pending = '';
    for await (const chunk of normalizedChunks(source, state)) {
        let start = 0;
        let newline = chunk.indexOf('\n');
        while (newline >= 0) {
            checkCancellation(state);
            yield pending + chunk.slice(start, newline);
            pending = '';
            start = newline + 1;
            newline = chunk.indexOf('\n', start);
        }
        pending += chunk.slice(start);
    }
    yield pending;
}

async function* significantLines(
    source: CheckerOutput,
    id: 'trimcmp' | 'lcmp',
    state: Cancellation,
) {
    let emptyLines = 0;
    for await (const line of lines(source, state)) {
        const normalized =
            id === 'trimcmp'
                ? line.replace(/[ \t]+$/g, '')
                : line.trim().replace(/\s+/g, ' ');
        if (!normalized) {
            emptyLines += 1;
            continue;
        }
        while (emptyLines > 0) {
            checkCancellation(state);
            yield '';
            emptyLines -= 1;
        }
        yield normalized;
    }
}

async function* tokens(source: CheckerOutput, state: Cancellation) {
    let pending = '';
    for await (const chunk of textChunks(source, state)) {
        for (const part of chunk.matchAll(/\s+|\S+/g)) {
            checkCancellation(state);
            if (/^\s/.test(part[0])) {
                if (pending) yield pending;
                pending = '';
            } else {
                pending += part[0];
            }
        }
    }
    if (pending) yield pending;
}

const verdict = (
    value: 'AC' | 'WA' | 'ERR',
    location?: string,
): BuiltinCheckerResult => ({
    pass: value === 'AC',
    verdict: value,
    // File testcases publish a status, never output excerpts or diff diagnostics.
    message: value,
    location: value === 'WA' ? location : undefined,
});

/** Stream one line/token at a time and preserve the existing checker rules. */
export const runBuiltinFileChecker = async (
    id: BuiltinCheckerId,
    expected: CheckerOutput,
    actual: CheckerOutput,
    run?: LocalRun,
    options: { input?: CheckerOutput; timeoutMs?: number } = {},
): Promise<BuiltinCheckerResult & { cancelled?: boolean }> => {
    const native = await runNativeFileChecker(
        id,
        expected,
        actual,
        run,
        options,
    );
    if (native) return native;
    const state = { stopped: Boolean(run?.cancelled) };
    const removeListener = run?.onCancel(() => {
        state.stopped = true;
    });
    const lineMode = id === 'trimcmp' || id === 'lcmp';
    const expectedItems = lineMode
        ? significantLines(expected, id, state)
        : tokens(expected, state);
    const actualItems = lineMode
        ? significantLines(actual, id, state)
        : tokens(actual, state);
    let mismatch = false;
    let itemIndex = 0;
    let location: string | undefined;
    try {
        while (true) {
            checkCancellation(state);
            const [expectedItem, actualItem] = await Promise.all([
                expectedItems.next(),
                actualItems.next(),
            ]);
            if (expectedItem.done && actualItem.done)
                return verdict(mismatch ? 'WA' : 'AC', location);
            itemIndex += 1;
            // Invalid expected tokens win over length/value mismatches, as in
            // runBuiltinChecker. Keep scanning expected after any earlier WA.
            if (!lineMode && id !== 'wcmp' && !expectedItem.done) {
                const validation = runBuiltinChecker(
                    id,
                    expectedItem.value,
                    expectedItem.value,
                );
                if (validation.verdict === 'ERR') return verdict('ERR');
            }
            if (expectedItem.done || actualItem.done) {
                mismatch = true;
                location ??= expectedItem.done
                    ? `实际输出多出第 ${itemIndex} ${lineMode ? '行' : '项'}`
                    : `实际输出缺少第 ${itemIndex} ${lineMode ? '行' : '项'}`;
            } else if (lineMode || id === 'wcmp') {
                mismatch ||= expectedItem.value !== actualItem.value;
            } else if (!mismatch) {
                mismatch = !runBuiltinChecker(
                    id,
                    expectedItem.value,
                    actualItem.value,
                ).pass;
            }
            if (mismatch)
                location ??= `第 ${itemIndex} ${lineMode ? '行' : '项'}不同`;
            if (mismatch && (lineMode || id === 'wcmp'))
                return verdict('WA', location);
        }
    } catch (error) {
        if (error instanceof ComparisonCancelled)
            return { ...verdict('WA'), cancelled: true };
        throw error;
    } finally {
        removeListener?.();
        await Promise.all([
            expectedItems.return(undefined),
            actualItems.return(undefined),
        ]);
    }
};
