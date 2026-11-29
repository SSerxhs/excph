import test from 'node:test';
import assert from 'node:assert/strict';
import {
    fetchStatusPage,
    pageExplicitUserAction,
    pageNeedsUserAction,
    pageSubmissionFailure,
    parseBytes,
    parseMilliseconds,
} from '../oj/dom';
import { parseHTML } from 'linkedom';

test('verdict tracking retries HTTP 429 without repeating submission', async () => {
    const statuses = [429, 429, 200];
    const delays: number[] = [];
    const response = await fetchStatusPage(
        'https://judge.test/status',
        {},
        {
            fetch: (async () =>
                ({
                    status: statuses.shift()!,
                    headers: new Headers({ 'retry-after': '0' }),
                }) as Response) as typeof fetch,
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
            },
        },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(delays, [1000, 1000]);
});

test('verdict tracking retries transient browser fetch failures', async () => {
    let attempts = 0;
    const delays: number[] = [];
    const response = await fetchStatusPage(
        'https://judge.test/status',
        {},
        {
            fetch: (async () => {
                attempts += 1;
                if (attempts < 3) throw new TypeError('Failed to fetch');
                return new Response('ok', { status: 200 });
            }) as typeof fetch,
            sleep: async (milliseconds) => {
                delays.push(milliseconds);
            },
        },
    );
    assert.equal(response.status, 200);
    assert.equal(attempts, 3);
    assert.deepEqual(delays, [500, 1000]);
});

const documentWithText = (text: string): Document =>
    ({
        body: { innerText: text },
        querySelector: () => null,
    }) as unknown as Document;

test('submission page errors are categorized without copying page contents', () => {
    assert.equal(
        pageSubmissionFailure(
            documentWithText('You have submitted exactly the same code before'),
        )?.code,
        'duplicate_code',
    );
    assert.equal(
        pageSubmissionFailure(documentWithText('You must register for contest'))
            ?.userAction,
        true,
    );
    assert.equal(
        pageSubmissionFailure(documentWithText('题目不存在'))?.code,
        'problem_unavailable',
    );
    assert.equal(
        pageSubmissionFailure(documentWithText('Problem not found'))?.code,
        'problem_unavailable',
    );
    assert.equal(
        pageSubmissionFailure(documentWithText('Everything is fine')),
        null,
    );
});

test('Cloudflare and Turnstile gates require browser action structurally', () => {
    const cloudflare = parseHTML(
        '<iframe src="https://challenges.cloudflare.com/turnstile/v0/abc"></iframe>',
    ).document as unknown as Document;
    assert.match(pageExplicitUserAction(cloudflare) ?? '', /Cloudflare/);
    assert.match(pageNeedsUserAction(cloudflare) ?? '', /Cloudflare/);

    const solved = parseHTML(
        '<div class="cf-turnstile"></div><input name="cf-turnstile-response" value="token">',
    ).document as unknown as Document;
    assert.equal(pageExplicitUserAction(solved), null);

    const harmless = parseHTML(
        '<nav><a href="/login">Sign In</a></nav><main>Submit code</main>',
    ).document as unknown as Document;
    assert.equal(pageExplicitUserAction(harmless), null);

    const loginPage = parseHTML(
        '<form action="/login"><input type="password" name="password"></form>',
    ).document as unknown as Document;
    assert.equal(pageExplicitUserAction(loginPage), null);
    assert.equal(pageNeedsUserAction(loginPage), null);

    const loginText = documentWithText(
        'Please log in. 请登录后再继续，立即登录。',
    );
    assert.equal(pageNeedsUserAction(loginText), null);
});

test('resource values are parsed for status events', () => {
    assert.equal(parseMilliseconds('31 ms'), 31);
    assert.equal(parseMilliseconds('1.5 s'), 1500);
    assert.equal(parseBytes('4 KiB'), 4096);
    assert.equal(parseBytes('2 MB'), 2 * 1024 * 1024);
});
