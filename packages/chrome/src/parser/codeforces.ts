import { sampleLineGroups, type ParsedTask } from '@cph/protocol';
import { pairTests, preText, sampleLineText } from './dom';

/** Read CF's rendered sample metadata without executing page scripts. */
const lineGroups = (pre: Element) => {
    const text = preText(pre).replace(/\r\n?/g, '\n');
    if (text.length > 65536) return;
    const lines = Array.from(pre.querySelectorAll('.test-example-line'));
    if (!lines.length || lines.length > 10000) return;
    const groups: number[] = [];
    for (const line of lines) {
        const ids = Array.from(line.classList)
            .map((name) => /^test-example-line-(\d+)$/.exec(name))
            .filter((match): match is RegExpExecArray => match !== null);
        const odd = line.classList.contains('test-example-line-odd');
        const even = line.classList.contains('test-example-line-even');
        if (ids.length > 1 || (odd && even)) return;
        const group = ids.length === 1 ? Number(ids[0][1]) : undefined;
        if (group === undefined || !Number.isSafeInteger(group) || group > 100000) return;
        if ((odd && group % 2 !== 1) || (even && group % 2 !== 0)) return;
        // A source block can contain an empty line or more than one text line.
        const count = sampleLineText(line).replace(/\r\n?/g, '\n').split('\n').length;
        if (groups.length + count > 10000) return;
        for (let i = 0; i < count; i++) groups.push(group);
    }
    // A uniform default ID (or alternating CSS classes alone) is not settestcase metadata.
    if (new Set(groups).size < 2) return;
    return sampleLineGroups({ text, groups }, text);
};

export const codeforcesSamples = (statement: Element): ParsedTask['tests'] => {
    const inputs = Array.from(statement.querySelectorAll('.sample-test .input pre'));
    const outputs = Array.from(statement.querySelectorAll('.sample-test .output pre'));
    return pairTests(inputs, outputs).map((test, index) => {
        const input = lineGroups(inputs[index]);
        const output = lineGroups(outputs[index]);
        if (!input && !output) return test;
        return {
            ...test,
            sampleGroups: {
                ...(input ? { input } : {}),
                ...(output ? { output } : {}),
            },
        };
    });
};
