import { ContestRequestBroker } from '../submission/ContestRequestBroker';
import type { ParsedTask, ServerMessage } from '@cph/protocol';

const task = { name: 'A' } as ParsedTask;

describe('contest request broker', () => {
    test('correlates a contest result and disposes pending work', async () => {
        let sent: ServerMessage | undefined;
        const broker = new ContestRequestBroker((message) => (sent = message));
        const result = broker.request({
            oj: 'atcoder',
            contestId: 'abc350',
            url: 'https://atcoder.jp/contests/abc350/tasks',
        });
        if (sent?.type !== 'contest_request') throw new Error('not sent');
        expect(broker.accept(sent.requestId, true, [task], undefined)).toBe(
            true,
        );
        await expect(result).resolves.toEqual([task]);

        const pending = broker.request({
            oj: 'qoj',
            contestId: '1',
            url: 'https://qoj.ac/contest/1',
        });
        broker.dispose('closed');
        await expect(pending).rejects.toThrow('closed');
    });
});
