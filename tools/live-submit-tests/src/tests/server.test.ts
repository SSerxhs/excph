import assert from 'assert/strict';
import test from 'node:test';
import {
    PROTOCOL_VERSION,
    type ClientMessage,
    type SubmissionRequest,
} from '@cph/protocol';
import { WebSocket } from 'ws';
import { LiveProtocolServer } from '../server';

test('exchanges a real submission request, heartbeat, ack, event and diagnostic', async () => {
    const server = new LiveProtocolServer({ port: 0, heartbeatMs: 10 });
    await server.start();
    const health = await fetch(
        `http://127.0.0.1:${server.listeningPort()}/cph-submit/health`,
    );
    assert.equal(health.status, 200);
    assert.equal(
        ((await health.json()) as { liveTest: boolean }).liveTest,
        true,
    );
    const socket = new WebSocket(
        `ws://127.0.0.1:${server.listeningPort()}/cph-submit/ws?token=test-token`,
    );
    const request: SubmissionRequest = {
        protocolVersion: PROTOCOL_VERSION,
        jobId: 'job',
        oj: 'codeforces',
        problem: {
            url: 'https://codeforces.com/problemset/problem/4/A',
            id: '4A',
            contestId: '4',
            index: 'A',
        },
        language: 'cpp',
        sourceCode: 'int main() {}',
        sourceHash: 'hash',
        createdAt: new Date(0).toISOString(),
    };
    const ack = new Promise<string>((resolve) => server.onAck(resolve));
    const heartbeat = new Promise<void>((resolve) => {
        socket.on('message', (raw) => {
            const message = JSON.parse(raw.toString()) as { type: string };
            if (message.type === 'ping') resolve();
        });
    });
    const submissionEvent = new Promise<string>((resolve) =>
        server.onSubmissionEvent((event) => resolve(event.verdict ?? '')),
    );
    socket.on('message', (raw) => {
        const message = JSON.parse(raw.toString()) as {
            type: string;
            request?: SubmissionRequest;
        };
        if (message.type !== 'submit_request') return;
        socket.send(
            JSON.stringify({
                type: 'ack',
                protocolVersion: PROTOCOL_VERSION,
                jobId: message.request!.jobId,
            } satisfies ClientMessage),
        );
        socket.send(
            JSON.stringify({
                type: 'event',
                protocolVersion: PROTOCOL_VERSION,
                event: {
                    protocolVersion: PROTOCOL_VERSION,
                    jobId: message.request?.jobId ?? '',
                    sequence: 1,
                    state: 'accepted',
                    verdict: 'Accepted',
                    submissionId: '123',
                    detailUrl: 'https://codeforces.com/contest/4/submission/123',
                    timestamp: new Date(0).toISOString(),
                },
            } satisfies ClientMessage),
        );
    });
    await new Promise<void>((resolve) => socket.once('open', () => resolve()));
    socket.send(
        JSON.stringify({
            type: 'diagnostic',
            protocolVersion: PROTOCOL_VERSION,
            diagnostic: {
                browserVersion: 'test-version',
                timestamp: new Date().toISOString(),
                jobs: [],
            },
        } satisfies ClientMessage),
    );
    await server.waitForCompatibleBrowser('test-version', 1_000);
    await assert.rejects(
        server.waitForCompatibleBrowser('new-version', 1_000),
        /Browser backend test-version is connected, but new-version is required/,
    );
    server.sendSubmission(request);
    assert.equal(await ack, 'job');
    await heartbeat;
    assert.equal(await submissionEvent, 'Accepted');
    socket.close();
    await server.stop();
});

test('refuses to steal an occupied companion port', async () => {
    const owner = new LiveProtocolServer({ port: 0 });
    await owner.start();
    const contender = new LiveProtocolServer({
        port: owner.listeningPort(),
    });
    await assert.rejects(
        contender.start(),
        /Close the VS Code window that owns the exCPH companion service/,
    );
    await owner.stop();
});
