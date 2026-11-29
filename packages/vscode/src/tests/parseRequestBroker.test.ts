import { ParseRequestBroker } from '../submission/ParseRequestBroker';
import type { ParsedTask, ServerMessage } from '@cph/protocol';

const task: ParsedTask = {
    name: 'A',
    group: 'Codeforces',
    url: 'https://codeforces.com/contest/1/problem/A',
    interactive: false,
    memoryLimit: 256,
    timeLimit: 1000,
    tests: [{ input: '1', output: '1' }],
    testType: 'single',
    input: { type: 'stdin' },
    output: { type: 'stdout' },
    languages: { java: { mainClass: 'Main', taskClass: 'A' } },
    batch: { id: 'batch', size: 1 },
    cph: {
        schemaVersion: 1,
        oj: 'codeforces',
        problemId: '1A',
        contestId: '1',
        index: 'A',
        canonicalUrl: 'https://codeforces.com/contest/1/problem/A',
        sourceUrl: 'https://codeforces.com/contest/1/problem/A',
        parser: 'cph-browser/codeforces',
        parsedAt: new Date(0).toISOString(),
    },
};

describe('parse request broker', () => {
    test('correlates a browser result with its VS Code request', async () => {
        let sent: ServerMessage | undefined;
        const broker = new ParseRequestBroker((message) => (sent = message));
        const result = broker.request();
        expect(sent?.type).toBe('parse_request');
        if (sent?.type !== 'parse_request') throw new Error('not sent');
        expect(broker.accept(sent.requestId, true, task, undefined)).toBe(true);
        await expect(result).resolves.toBe(task);
    });

    test('propagates parser errors and ignores unknown results', async () => {
        let sent: ServerMessage | undefined;
        const broker = new ParseRequestBroker((message) => (sent = message));
        const result = broker.request();
        if (sent?.type !== 'parse_request') throw new Error('not sent');
        expect(
            broker.accept(sent.requestId, false, undefined, 'unsupported page'),
        ).toBe(true);
        await expect(result).rejects.toThrow('unsupported page');
        expect(broker.accept('missing', true, task, undefined)).toBe(false);
    });
});
