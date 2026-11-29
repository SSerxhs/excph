import { BuiltinCheckerId, runBuiltinChecker } from '../builtinCheckers';

export type OutputHighlight = { start: number; end: number };
export type OutputComparison = {
    expectedText: string;
    expected: OutputHighlight[];
    actual: OutputHighlight[];
    truncated: boolean;
};

const MAX_TEXT_LENGTH = 200_000;
const MAX_HIGHLIGHTS = 1000;
type Unit = { text: string; start: number; end: number; breakEnd?: number };

const words = (text: string, offset = 0): Unit[] => {
    const result: Unit[] = [];
    const pattern = /\S+/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
        result.push({
            text: match[0],
            start: offset + match.index,
            end: offset + match.index + match[0].length,
        });
    }
    return result;
};

const lines = (text: string): Unit[] => {
    const result: Unit[] = [];
    const pattern = /([^\r\n]*)(\r\n|\r|\n|$)/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) && match[0].length > 0) {
        const content = match[1].replace(/[ \t]+$/g, '');
        result.push({
            text: content,
            start: match.index,
            end: match.index + content.length,
            breakEnd: match.index + match[0].length,
        });
    }
    return result;
};

/** Diagnostic ranges use the same cmp as judging, never a second verdict rule. */
export const compareOutput = (
    id: BuiltinCheckerId,
    expectedText: string,
    actualText: string,
): OutputComparison => {
    const result: OutputComparison = {
        expectedText,
        expected: [],
        actual: [],
        truncated: false,
    };
    if (expectedText.length + actualText.length > MAX_TEXT_LENGTH) {
        result.truncated = true;
        return result;
    }
    const mark = (side: 'expected' | 'actual', unit?: Unit) => {
        if (result.expected.length + result.actual.length >= MAX_HIGHLIGHTS) {
            result.truncated = true;
            return;
        }
        const end =
            side === 'expected' ? expectedText.length : actualText.length;
        const range = unit
            ? {
                  start: unit.start,
                  end:
                      unit.end > unit.start
                          ? unit.end
                          : unit.breakEnd ?? unit.end,
              }
            : { start: end, end };
        const previous = result[side][result[side].length - 1];
        if (previous?.start === range.start && previous.end === range.end)
            return;
        result[side].push(range);
    };
    const compareWords = (
        expected: Unit[],
        actual: Unit[],
        cmp: BuiltinCheckerId,
        expectedEnd = expectedText.length,
        actualEnd = actualText.length,
    ) => {
        for (
            let index = 0;
            index < Math.max(expected.length, actual.length);
            index++
        ) {
            if (result.truncated) break;
            const left = expected[index];
            const right = actual[index];
            if (
                left &&
                right &&
                runBuiltinChecker(cmp, left.text, right.text).pass
            )
                continue;
            if (!left && right && runBuiltinChecker(cmp, '', right.text).pass)
                continue;
            mark(
                'expected',
                left ?? { text: '', start: expectedEnd, end: expectedEnd },
            );
            mark(
                'actual',
                right ?? { text: '', start: actualEnd, end: actualEnd },
            );
        }
    };
    if (id === 'trimcmp' || id === 'lcmp') {
        const left = lines(expectedText);
        const right = lines(actualText);
        const empty = (unit: Unit) =>
            id === 'lcmp' ? !unit.text.trim() : !unit.text;
        while (left.length && empty(left[left.length - 1])) left.pop();
        while (right.length && empty(right[right.length - 1])) right.pop();
        for (
            let index = 0;
            index < Math.max(left.length, right.length);
            index++
        ) {
            if (result.truncated) break;
            const a = left[index];
            const b = right[index];
            if (a && b && runBuiltinChecker(id, a.text, b.text).pass) continue;
            if (id === 'lcmp' && a && b) {
                compareWords(
                    words(a.text, a.start),
                    words(b.text, b.start),
                    'wcmp',
                    a.end,
                    b.end,
                );
            } else {
                mark('expected', a);
                mark('actual', b);
            }
        }
    } else {
        compareWords(words(expectedText), words(actualText), id);
    }
    return result;
};
