import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { identifyProblem, selectLanguageOption, submissionStatusCode } from '@cph/protocol';
import {
    CodeforcesAdapter,
    candidateMatchesRequest,
    codeforcesApiEventFromPayload,
    codeforcesCandidatesFromApi,
    codeforcesStatusUrlFromReceipt,
    canonicalizeSource,
    collectCodeforcesCandidates,
    findCodeforcesReceipt,
    freshCodeforcesStatusUrl,
    hashCanonicalSource,
    hasCodeforcesResourceUsage,
    mergeCodeforcesTerminalEvent,
    parseCodeforcesRealtimeEvent,
    parseCodeforcesStatusDocument,
    parseCodeforcesTime,
    preferCodeforcesObservedEvent,
    recoverCodeforcesReceipt,
    submitCodeforcesForm,
} from '../oj/codeforces';
import { DOMParser, parseHTML } from 'linkedom';
import { pageSubmissionFailure } from '../oj/dom';
import {
    LuoguAdapter,
    describeLuoguFailure,
    isLuoguCaptchaChallenge,
    luoguLanguageOptions,
    parseLuoguSubmissionId,
    parseLuoguRecordResponse,
    readLuoguPageContext,
} from '../oj/luogu';
import { updateLanguageCache } from '../oj/types';
import {
    findNowcoderReceipt,
    NowcoderAdapter,
    parseNowcoderPracticeResult,
    parseNowcoderStatus,
    parseNowcoderStatusPayload,
} from '../oj/nowcoder';
import { classifyDomesticOjNavigationError } from '../network';
import {
    hasConfirmedSubmissionReceipt,
    preserveSubmissionProgress,
    shouldActivateSubmissionTab,
    shouldIgnoreSubmissionNavigationError,
    shouldSkipSubmissionEvent,
    submissionEventsForReplay,
} from '../events';
import { installQojNativePollingThrottle } from '../qojPolling';
import {
    AtCoderAdapter,
    atCoderDisplayedSourceMatchesHash,
    collectAtCoderCandidates,
    findAtCoderReceipt,
    parseAtCoderTimestamp,
    parseAtCoderStatusDocument,
    parseAtCoderStatusPayload,
} from '../oj/atcoder';
import {
    PtaAdapter,
    findPtaReceipt,
    findPtaSubmissionApiUrl,
    parsePtaStatusDocument,
    parsePtaSubmissionPayload,
} from '../oj/pta';
import { readFreshPtaSubmissionResult } from '../ptaPolling';
import {
    QojAdapter,
    extractQojUsername,
    findQojReceipt,
    findQojReceiptInList,
    parseQojStatusDocument,
    qojDisplayedSourceMatchesHash,
    qojSourceBlocks,
    recoverQojReceiptOnce,
} from '../oj/qoj';
import {
    LibreOjAdapter,
    collectLibreOjLanguages,
    parseLibreOjCapture,
    parseLibreOjStatusDocument,
} from '../oj/libreoj';
import {
    VirtualJudgeAdapter,
    parseVirtualJudgePayload,
} from '../oj/virtualjudge';
import {
    HduAdapter,
    collectHduLanguages,
    hduLegacyCodeLength,
    hduDisplayedSourceMatchesHash,
    hduSourceBlocks,
    parseHduTimestamp,
    parseHduStatusDocument,
    recoverHduReceiptOnce,
    validateHduSourceLength,
} from '../oj/hdu';
import {
    CodeChefAdapter,
    codeChefLanguageOptions,
    codeChefSourceMatchesHash,
    extractCodeChefCsrfToken,
    parseCodeChefReceipt,
    parseCodeChefResult,
    recoverCodeChefReceiptOnce,
} from '../oj/codechef';
import { HydroAdapter, parseHydroStatusDocument } from '../oj/hydro';
import { collectJisuankeLanguages, parseJisuankeResult } from '../oj/jisuanke';

test('Hydro adapter reads its native form and exact record resources', async () => {
    const adapter = new HydroAdapter();
    const { document, window } = parseHTML(`
        <form method="post">
          <select name="lang">
            <option value="cc.cc20">GNU C++20</option>
            <option value="cc.cc23">GNU C++23</option>
            <option value="py.py3">Python 3.12</option>
          </select>
          <textarea name="code"></textarea>
          <input type="submit" value="Submit">
        </form>`);
    const options = await adapter.loadLanguages({
        document: document as unknown as Document,
        location: window.location as unknown as Location,
    });
    assert.equal(adapter.selectLanguage('cpp', options)?.value, 'cc.cc23');
    const request = {
        protocolVersion: 1 as const,
        jobId: 'hydro',
        oj: 'hydro' as const,
        problem: {
            url: 'https://hydro.ac/d/system/p/1',
            id: '1',
            contestId: 'system',
        },
        language: 'cpp' as const,
        sourceCode: '',
        sourceHash: '',
        createdAt: '2026-08-24T00:00:00.000Z',
    };
    assert.equal(
        adapter.resolveSubmitUrl(request),
        'https://hydro.ac/d/system/p/1/submit',
    );
    const status = parseHTML(`
      <div id="status" data-status="1">
        <h1 class="section__title"><span style="color: green">100</span>
        <span class="record-status--text accepted">Accepted</span></h1>
        <table><tr><td class="col--time">84ms</td><td class="col--memory">12.5 MiB</td></tr></table>
      </div>
      <dl id="summary"><dt>Total Time</dt><dd>102ms</dd><dt>Peak Memory</dt><dd>12.5 MiB</dd></dl>
    `).document;
    const event = parseHydroStatusDocument(status as unknown as Document, {
        jobId: 'hydro',
        submissionId: '0123456789abcdef01234567',
        detailUrl: 'https://hydro.ac/d/system/record/0123456789abcdef01234567',
    });
    assert.equal(event?.state, 'accepted');
    assert.equal(event?.score, 100);
    assert.equal(event?.timeMs, 102);
    assert.equal(event?.memoryBytes, Math.round(12.5 * 1024 * 1024));
});

test('Jisuanke dynamic languages and solve result preserve resources', () => {
    const options = collectJisuankeLanguages([
        { value: 'cpp20', label: 'GNU C++20' },
        { value: 'cpp23', label: 'GNU C++23' },
        { value: 'python3', label: 'Python 3.12' },
        { value: 'rust2024', label: 'Rust 2024 stable' },
    ]);
    assert.equal(selectLanguageOption('cpp', options)?.value, 'cpp23');
    const event = parseJisuankeResult(
        { status: 'AC', usedTime: 84, usedMemory: 1234, score: 100 },
        {
            jobId: 'jisuanke',
            submissionId: 'solve-key',
            detailUrl: 'https://www.jisuanke.com/problem/T1001',
        },
    );
    assert.equal(event?.state, 'accepted');
    assert.equal(event?.score, 100);
    assert.equal(event?.timeMs, 84);
    assert.equal(event?.memoryBytes, 1234 * 1024);
});

test('CodeChef adapter uses current API fields and dynamic languages', async () => {
    const source = '#include <iostream>\nint main(){}\n';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'codechef-job',
        oj: 'codechef' as const,
        problem: {
            url: 'https://www.codechef.com/problems/FLOW001',
            id: 'FLOW001',
            index: 'FLOW001',
        },
        language: 'cpp' as const,
        sourceCode: source,
        sourceHash: createHash('sha256').update(source).digest('hex'),
        createdAt: '2026-08-24T01:00:00.000Z',
    };
    const { document } = parseHTML(
        `<html><head><script>window.csrfToken = "current-token";</script></head></html>`,
    );
    assert.equal(
        extractCodeChefCsrfToken(document as unknown as Document),
        'current-token',
    );
    const options = codeChefLanguageOptions([
        {
            id: '42',
            short_name: 'C++',
            short_qualified_name: 'CPP20',
            full_name: 'C++',
            version: 'gcc 13.2.0',
        },
        {
            id: '116',
            short_name: 'PYTH 3',
            full_name: 'Python3',
            version: 'python 3.9.5',
        },
        {
            id: '93',
            short_name: 'rust',
            full_name: 'Rust',
            version: 'rust 1.56',
        },
    ]);
    assert.equal(selectLanguageOption('cpp', options)?.value, '42');
    assert.equal(selectLanguageOption('python', options)?.value, '116');
    assert.equal(selectLanguageOption('rust', options)?.value, '93');
    const previousFetch = globalThis.fetch;
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    Object.assign(globalThis, {
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            requests.push({ url, init });
            if (url.includes('/languages/'))
                return Response.json({
                    languages: [
                        {
                            id: '42',
                            short_name: 'C++',
                            short_qualified_name: 'CPP20',
                            version: 'gcc 13.2.0',
                        },
                    ],
                });
            return Response.json({ result_code: 'wait', upid: '987654321' });
        },
    });
    try {
        const adapter = new CodeChefAdapter();
        assert.equal(
            adapter.resolveSubmitUrl(request),
            'https://www.codechef.com/problems/FLOW001',
        );
        const receipt = await adapter.submit(request, {
            document: document as unknown as Document,
            location: {
                href: request.problem.url,
                origin: 'https://www.codechef.com',
            } as Location,
        });
        assert.equal(receipt?.submissionId, '987654321');
        const post = requests.find((entry) => entry.init?.method === 'POST');
        assert.equal(
            new Headers(post?.init?.headers).get('x-csrf-token'),
            'current-token',
        );
        const body = post?.init?.body as FormData;
        assert.equal(body.get('sourceCode'), source);
        assert.equal(body.get('language'), '42');
        assert.equal(body.get('problemCode'), 'FLOW001');
        assert.equal(body.get('contestCode'), 'PRACTICE');

        const courseUrl =
            'https://www.codechef.com/practice/course/arrays-strings-sorting/INTARR01/problems/MISSP';
        const courseAdapter = new CodeChefAdapter();
        assert.equal(
            courseAdapter.resolveSubmitUrl({
                ...request,
                problem: {
                    url: courseUrl,
                    id: 'MISSP',
                    contestId: 'INTARR01',
                    index: 'MISSP',
                },
            }),
            'https://www.codechef.com/INTARR01/problems/MISSP',
        );
        await courseAdapter.loadLanguages({
            document: document as unknown as Document,
            location: {
                href: courseUrl,
                origin: 'https://www.codechef.com',
            } as Location,
        });
        assert.equal(
            requests.some((entry) =>
                entry.url.endsWith('/api/ide/INTARR01/languages/MISSP'),
            ),
            true,
        );
    } finally {
        Object.assign(globalThis, { fetch: previousFetch });
    }
});

test('CodeChef exact result maps verdict, score, time and memory', () => {
    const request = {
        protocolVersion: 1 as const,
        jobId: 'codechef-result',
        oj: 'codechef' as const,
        problem: {
            url: 'https://www.codechef.com/problems/FLOW001',
            id: 'FLOW001',
        },
        language: 'cpp' as const,
        sourceCode: '',
        sourceHash: '',
        createdAt: new Date(0).toISOString(),
    };
    const receipt = parseCodeChefReceipt(
        { result_code: 'wait', upid: 987654321 },
        request,
        'https://www.codechef.com',
    )!;
    const event = parseCodeChefResult(
        {
            result_code: 'accepted',
            upid: '987654321',
            score: 100,
            time: '0.02',
            mem: '5.5M',
        },
        receipt,
    );
    assert.equal(event?.state, 'accepted');
    assert.equal(event?.verdict, 'Accepted');
    assert.equal(event?.score, 100);
    assert.equal(event?.timeMs, 20);
    assert.equal(event?.memoryBytes, Math.round(5.5 * 1024 * 1024));
    assert.equal(
        parseCodeChefResult({ result_code: 'wait' }, receipt)?.state,
        'judging',
    );
    const wrong = parseCodeChefResult(
        {
            result_code: 'wrong',
            custom__message: '',
            result_description: '',
            score: 0,
            time: 0,
        },
        receipt,
    );
    assert.equal(wrong?.state, 'rejected');
    assert.equal(wrong?.verdict, 'Wrong Answer');
    assert.equal(wrong?.score, 0);
    assert.equal(wrong?.timeMs, 0);
    assert.equal(
        parseCodeChefResult(
            { result_code: 'judge_error', custom__message: '' },
            receipt,
        )?.verdict,
        'Internal Error',
    );
});

test('CodeChef lost POST response enters recovery without a second POST', async () => {
    const { document } = parseHTML(
        '<script>window.csrfToken="token";</script>',
    );
    const request = {
        protocolVersion: 1 as const,
        jobId: 'codechef-ambiguous',
        oj: 'codechef' as const,
        problem: {
            url: 'https://www.codechef.com/problems/FLOW001',
            id: 'FLOW001',
        },
        language: 'cpp' as const,
        sourceCode: 'int main(){}',
        sourceHash: '',
        createdAt: new Date(0).toISOString(),
    };
    const previousFetch = globalThis.fetch;
    let posts = 0;
    Object.assign(globalThis, {
        fetch: async (_input: string | URL | Request, init?: RequestInit) => {
            if (init?.method === 'POST') {
                posts += 1;
                throw new TypeError('Failed to fetch');
            }
            return Response.json({
                languages: [
                    {
                        id: '42',
                        short_name: 'C++',
                        short_qualified_name: 'CPP20',
                    },
                ],
            });
        },
    });
    try {
        const receipt = await new CodeChefAdapter().submit(request, {
            document: document as unknown as Document,
            location: {
                href: request.problem.url,
                origin: 'https://www.codechef.com',
            } as Location,
        });
        assert.equal(receipt, null);
        assert.equal(posts, 1);
    } finally {
        Object.assign(globalThis, { fetch: previousFetch });
    }
});

test('CodeChef recovery ignores old identical source and verifies the new id', async () => {
    const source = 'int main(){}\n';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'codechef-recovery',
        oj: 'codechef' as const,
        problem: {
            url: 'https://www.codechef.com/problems/FLOW001',
            id: 'FLOW001',
        },
        language: 'cpp' as const,
        sourceCode: source,
        sourceHash: createHash('sha256').update(source).digest('hex'),
        createdAt: '2026-08-24T01:00:00.000Z',
    };
    const { document } = parseHTML(
        '<script>window.csrfToken="token";</script>',
    );
    const previousFetch = globalThis.fetch;
    const viewed: string[] = [];
    Object.assign(globalThis, {
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            if (url.includes('/my-submissions/'))
                return Response.json({
                    submissions: [
                        {
                            id: '100',
                            submission_date: '2026-08-24T00:00:00.000Z',
                            language: 'C++20',
                        },
                        {
                            id: '101',
                            submission_date: '2026-08-24T01:00:01.000Z',
                            language: 'C++20',
                        },
                    ],
                });
            viewed.push(url);
            return Response.json({ data: { code: source } });
        },
    });
    try {
        const receipt = await recoverCodeChefReceiptOnce(
            request,
            'https://www.codechef.com',
            '2026-08-24T01:00:00.000Z',
            document as unknown as Document,
        );
        assert.equal(receipt?.submissionId, '101');
        assert.equal(
            viewed.some((url) => url.endsWith('/100')),
            false,
        );
        assert.equal(
            viewed.some((url) => url.endsWith('/101')),
            true,
        );
        assert.equal(
            await codeChefSourceMatchesHash(
                source.replace(/\n/g, '\r\n'),
                request.sourceHash,
            ),
            true,
        );
    } finally {
        Object.assign(globalThis, { fetch: previousFetch });
    }
});

test('HDU adapter fills the current native form using its live language list', async () => {
    const { document, window } = parseHTML(`<html><body>
      <form action="/submit.php?action=submit" method="post">
        <input name="problemid" value="1000">
        <select name="language">
          <option value="0">G++</option><option value="1">GCC</option>
          <option value="2">C++</option><option value="5">Java</option>
        </select>
        <textarea name="usercode"></textarea>
        <input type="submit" value="Submit">
      </form></body></html>`);
    assert.deepEqual(collectHduLanguages(document as unknown as Document), [
        { value: '0', label: 'G++' },
        { value: '1', label: 'GCC' },
        { value: '2', label: 'C++' },
        { value: '5', label: 'Java' },
    ]);
    const request = {
        protocolVersion: 1 as const,
        jobId: 'hdu-job',
        oj: 'hdu' as const,
        problem: {
            url: 'https://acm.hdu.edu.cn/showproblem.php?pid=1000',
            id: '1000',
            index: '1000',
        },
        language: 'cpp' as const,
        sourceCode:
            'int main() { return 0; }\n// HDU source length boundary fixture.',
        sourceHash: '',
        createdAt: new Date(0).toISOString(),
    };
    const adapter = new HduAdapter();
    assert.equal(
        adapter.resolveSubmitUrl(request),
        'https://acm.hdu.edu.cn/submit.php?pid=1000',
    );
    const previousEvent = globalThis.Event;
    Object.assign(globalThis, { Event: window.Event });
    let clicked = false;
    document
        .querySelector('input[type="submit"]')
        ?.addEventListener('click', (event) => {
            clicked = true;
            event.preventDefault();
        });
    try {
        await assert.rejects(
            adapter.submit(
                { ...request, sourceCode: 'int main(){}' },
                {
                    document: document as unknown as Document,
                    location: {
                        href: adapter.resolveSubmitUrl(request),
                    } as Location,
                },
            ),
            /invalid_source_length/,
        );
        assert.equal(clicked, false);
        await adapter.submit(request, {
            document: document as unknown as Document,
            location: {
                href: adapter.resolveSubmitUrl(request),
                origin: 'https://acm.hdu.edu.cn',
            } as Location,
        });
        assert.equal(
            document.querySelector<HTMLSelectElement>('select[name="language"]')
                ?.value,
            '0',
        );
        assert.equal(
            document.querySelector<HTMLTextAreaElement>(
                'textarea[name="usercode"]',
            )?.value,
            request.sourceCode,
        );
        assert.equal(clicked, true);
    } finally {
        Object.assign(globalThis, { Event: previousEvent });
    }
});

test('HDU rejects invalid source lengths before reserving a submission', async () => {
    for (const size of [0, 49, 50, 65537]) {
        assert.equal(
            validateHduSourceLength('x'.repeat(size))?.code,
            'invalid_source_length',
        );
    }
    for (const size of [51, 65535, 65536]) {
        assert.equal(validateHduSourceLength('x'.repeat(size)), null);
    }
    assert.equal(
        validateHduSourceLength(' '.repeat(100))?.code,
        'invalid_source_length',
    );
    assert.equal(hduLegacyCodeLength('a\r\nb'), 3);
    assert.equal(
        validateHduSourceLength('中'.repeat(25))?.code,
        'invalid_source_length',
    );
    assert.equal(validateHduSourceLength('中'.repeat(26)), null);
    assert.equal(
        (await new HduAdapter().preflight({ sourceCode: 'int main(){}' }))
            ?.code,
        'invalid_source_length',
    );
    const { document } = parseHTML(
        '<body>Code length is improper! Make sure your code length is longer than 50 and not exceed 65536 Bytes.</body>',
    );
    assert.equal(
        pageSubmissionFailure(document as unknown as Document)?.code,
        'invalid_source_length',
    );
});

test('HDU status parser requires the exact run id and returns time and memory', async () => {
    const { document } = parseHTML(`<html><body><table>
      <tr><td>40971454</td><td>2026-08-23</td><td>Wrong Answer</td><td>1000</td><td>999MS</td><td>999K</td><td>1B</td><td>G++</td><td>other</td></tr>
      <tr><td>40971455</td><td>2026-08-23</td><td><font>Accepted</font></td><td>1000</td><td>15MS</td><td>1680K</td><td>139B</td><td>G++</td><td>me</td></tr>
    </table></body></html>`);
    const receipt = {
        jobId: 'hdu-job',
        submissionId: '40971455',
        detailUrl: 'https://acm.hdu.edu.cn/status.php?first=40971456&pid=1000',
    };
    const event = parseHduStatusDocument(
        document as unknown as Document,
        receipt,
    );
    assert.equal(event?.state, 'accepted');
    assert.equal(event?.timeMs, 15);
    assert.equal(event?.memoryBytes, 1680 * 1024);
    const queuedDocument = parseHTML(`<html><body><table>
      <tr><td>40971455</td><td>2026-08-23</td><td>Queuing</td><td>1000</td><td>0MS</td><td>0K</td><td>139B</td><td>G++</td><td>me</td></tr>
    </table></body></html>`).document;
    const queuedEvent = parseHduStatusDocument(
        queuedDocument as unknown as Document,
        receipt,
    );
    assert.equal(queuedEvent?.state, 'judging');
    assert.equal(queuedEvent?.timeMs, undefined);
    assert.equal(queuedEvent?.memoryBytes, undefined);
    const source = 'int main() {\n  return 0;\n}\n';
    const hash = createHash('sha256').update(source).digest('hex');
    assert.equal(await hduDisplayedSourceMatchesHash(source, hash), true);
    assert.equal(hduLegacyCodeLength('abc\n中文'), 8);
    const sourceDocument = parseHTML(
        `<textarea name="usercode">${source}</textarea>`,
    ).document;
    assert.deepEqual(hduSourceBlocks(sourceDocument as unknown as Document), [
        source,
    ]);
    assert.equal(
        parseHduTimestamp('2026-08-23 23:56:59'),
        Date.parse('2026-08-23T15:56:59.000Z'),
    );
});

test('HDU lost-response recovery rejects an old identical submission', async () => {
    const source = 'int main() { return 0; }\n';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'hdu-recover',
        oj: 'hdu' as const,
        problem: {
            url: 'https://acm.hdu.edu.cn/showproblem.php?pid=1000',
            id: '1000',
            index: '1000',
        },
        language: 'cpp' as const,
        sourceCode: source,
        sourceHash: createHash('sha256').update(source).digest('hex'),
        createdAt: '2026-08-24T01:00:00.000Z',
    };
    const status = `<html><body><table>
      <tr><td>100</td><td>2026-08-24 08:00:00</td><td>Accepted</td><td>1000</td><td>0MS</td><td>1K</td><td>1B</td><td>G++</td><td>me</td></tr>
      <tr><td>101</td><td>2026-08-24 09:00:01</td><td>Queuing</td><td>1000</td><td>0MS</td><td>0K</td><td>1B</td><td>G++</td><td>me</td></tr>
    </table></body></html>`;
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    const viewed: string[] = [];
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            if (url.includes('viewcode.php')) {
                viewed.push(url);
                return new Response(
                    `<textarea name="usercode">${source}</textarea>`,
                    { status: 200 },
                );
            }
            return new Response(status, { status: 200 });
        },
    });
    try {
        const receipt = await recoverHduReceiptOnce(
            request,
            'https://acm.hdu.edu.cn',
            'me',
            '2026-08-24T01:00:00.000Z',
        );
        assert.equal(receipt?.submissionId, '101');
        assert.equal(
            viewed.some((url) => url.includes('rid=100')),
            false,
        );
        assert.equal(
            viewed.some((url) => url.includes('rid=101')),
            true,
        );
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

test('HDU recovers the unique GB2312-length row when viewcode requires login', async () => {
    const source = 'int main() { /* 中文 */ return 1; }';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'hdu-gbk-recover',
        oj: 'hdu' as const,
        problem: {
            url: 'https://acm.hdu.edu.cn/showproblem.php?pid=1000',
            id: '1000',
            index: '1000',
        },
        language: 'cpp' as const,
        sourceCode: source,
        sourceHash: createHash('sha256').update(source).digest('hex'),
        createdAt: '2026-08-24T01:00:00.000Z',
    };
    const status = `<html><body><table>
      <tr><td>40971821</td><td>2026-08-24 09:00:00</td><td>Wrong Answer</td><td>1000</td><td>0MS</td><td>1740K</td><td>${hduLegacyCodeLength(source)}B</td><td>G++</td><td>me</td></tr>
    </table></body></html>`;
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) =>
            new Response(
                String(input).includes('viewcode.php')
                    ? '<html><body>User Login</body></html>'
                    : status,
                { status: 200 },
            ),
    });
    try {
        const receipt = await recoverHduReceiptOnce(
            request,
            'https://acm.hdu.edu.cn',
            'me',
            '2026-08-24T01:00:00.000Z',
        );
        assert.equal(receipt?.submissionId, '40971821');
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});
import {
    YOSUPO_API_ORIGIN,
    YosupoAdapter,
    parseYosupoStatusPayload,
    recoverYosupoReceiptOnce,
} from '../oj/yosupo';
import { KattisAdapter, parseKattisStatusPayload } from '../oj/kattis';
import {
    SpojAdapter,
    parseSpojMemory,
    parseSpojStatusDocument,
} from '../oj/spoj';

test('Kattis uses its live integrated-editor language and exact success URL', async () => {
    const { document } = parseHTML(`<html><body>
      <div id="editor-container" data-problem-name="different" data-submit-url="/problems/different/submit" data-may-submit="true"></div>
      <select id="editor_languages_list">
        <option value="C++17">C++17</option>
        <option value="C++23">C++23</option>
        <option value="Python 3">Python 3</option>
        <option value="Rust">Rust</option>
      </select></body></html>`);
    const previousChrome = globalThis.chrome;
    const messages: unknown[] = [];
    Object.assign(globalThis, {
        chrome: {
            runtime: {
                sendMessage: async (message: unknown) => {
                    messages.push(message);
                    return {
                        ok: true,
                        status: 200,
                        submissionId: '12345678',
                        detailUrl:
                            'https://open.kattis.com/submissions/12345678',
                    };
                },
            },
        },
    });
    try {
        const identity = identifyProblem(
            'https://open.kattis.com/problems/different',
        )!;
        const request = {
            protocolVersion: 1 as const,
            jobId: 'kattis-submit',
            oj: identity.oj,
            problem: identity.problem,
            language: 'cpp' as const,
            sourceCode: 'int main() {}',
            sourceHash: 'hash',
            createdAt: new Date().toISOString(),
        };
        const result = await new KattisAdapter().submit(request, {
            document: document as unknown as Document,
            location: {} as Location,
        });
        assert.deepEqual(messages, [
            {
                type: 'cph-kattis-submit-main-world',
                jobId: request.jobId,
                language: 'C++23',
            },
        ]);
        assert.equal(result?.submissionId, '12345678');
    } finally {
        Object.assign(globalThis, { chrome: previousChrome });
    }
});

test('Kattis status JSON maps numeric states and exact resources', () => {
    const previousParser = globalThis.DOMParser;
    Object.assign(globalThis, { DOMParser });
    try {
        const receipt = {
            jobId: 'kattis-status',
            submissionId: '12345678',
            detailUrl: 'https://open.kattis.com/submissions/12345678',
        };
        const running = parseKattisStatusPayload(
            {
                status_id: 5,
                testcase_index: 7,
                row_html: `<tr><td data-type="status">Running</td><td data-type="testcases">${'<i></i>'.repeat(12)}</td><td data-type="cpu">99 s</td></tr>`,
            },
            receipt,
        );
        assert.equal(running?.state, 'judging');
        assert.equal(running?.testNumber, 7);
        assert.equal(running?.testTotal, 12);
        assert.equal(running?.timeMs, undefined);
        const accepted = parseKattisStatusPayload(
            {
                status_id: 16,
                testcase_index: 12,
                row_html: `<tr><td data-type="status">Accepted (100)</td><td data-type="testcases">${'<i></i>'.repeat(12)}</td><td data-type="cpu">0.03 s</td><td data-type="memory">4 MiB</td></tr>`,
            },
            receipt,
        );
        assert.equal(accepted?.state, 'accepted');
        assert.equal(accepted?.testNumber, 12);
        assert.equal(accepted?.testTotal, 12);
        assert.equal(accepted?.score, 100);
        assert.equal(accepted?.timeMs, 30);
        assert.equal(accepted?.memoryBytes, 4 * 1024 * 1024);
    } finally {
        Object.assign(globalThis, { DOMParser: previousParser });
    }
});

test('SPOJ fills its native form and reads only the exact submission row', async () => {
    const { document, window } = parseHTML(`<html><body>
      <form action="/submit/complete/" method="post">
        <input name="problemcode" value="" />
        <select name="lang"><option value="44">C++14</option><option value="95">C++17</option><option value="116">Python 3</option><option value="152">Rust 1.75</option></select>
        <textarea name="file"></textarea><button type="submit">Send</button>
      </form></body></html>`);
    const previousEvent = globalThis.Event;
    Object.assign(globalThis, { Event: window.Event });
    try {
        let submitted = false;
        const form = document.querySelector('form') as HTMLFormElement;
        Object.assign(form, {
            requestSubmit: () => {
                submitted = true;
            },
        });
        const identity = identifyProblem(
            'https://www.spoj.com/problems/TEST/',
        )!;
        const request = {
            protocolVersion: 1 as const,
            jobId: 'spoj-submit',
            oj: identity.oj,
            problem: identity.problem,
            language: 'cpp' as const,
            sourceCode: '#include <iostream>\nint main() {}',
            sourceHash: 'hash',
            createdAt: new Date().toISOString(),
        };
        await new SpojAdapter().submit(request, {
            document: document as unknown as Document,
            location: {} as Location,
        });
        assert.equal(
            document.querySelector<HTMLInputElement>('[name="problemcode"]')
                ?.value,
            'TEST',
        );
        assert.equal(
            document.querySelector<HTMLSelectElement>('[name="lang"]')?.value,
            '95',
        );
        assert.equal(
            document.querySelector<HTMLTextAreaElement>('[name="file"]')?.value,
            request.sourceCode,
        );
        assert.equal(submitted, true);
    } finally {
        Object.assign(globalThis, { Event: previousEvent });
    }

    const status =
        parseHTML(`<table><thead><tr><th>ID</th><th>RESULT</th><th>TIME</th><th>MEM</th></tr></thead><tbody>
      <tr><td><a href="/files/src/9000/">9000</a></td><td>accepted</td><td>9.99</td><td>99M</td></tr>
      <tr id="solution-9001"><td><a href="/files/src/9001/">9001</a></td><td class="statusres">wrong answer</td><td>0.03</td><td>4096K</td></tr>
    </tbody></table>`).document as unknown as Document;
    const event = parseSpojStatusDocument(status, {
        jobId: 'spoj-status',
        submissionId: '9001',
        detailUrl: 'https://www.spoj.com/status/me/',
    });
    assert.equal(event?.state, 'rejected');
    assert.equal(event?.timeMs, 30);
    assert.equal(event?.memoryBytes, 4096 * 1024);
    assert.equal(parseSpojMemory('1.5M'), 1.5 * 1024 * 1024);

    const receiptPage = parseHTML('<input id="newSubmissionId" value="9001">')
        .document as unknown as Document;
    const identity = identifyProblem('https://www.spoj.com/problems/TEST/')!;
    assert.equal(
        new SpojAdapter().findReceipt(
            {
                protocolVersion: 1,
                jobId: 'spoj-receipt',
                oj: identity.oj,
                problem: identity.problem,
                language: 'cpp',
                sourceCode: '',
                sourceHash: '',
                createdAt: new Date().toISOString(),
            },
            {
                document: receiptPage,
                location: {
                    href: 'https://www.spoj.com/status/fixture_user/',
                } as Location,
            },
        )?.submissionId,
        '9001',
    );
});

test('Library Checker adapter reads live languages and keeps the exact receipt', async () => {
    const previousFetch = globalThis.fetch;
    const previousChrome = globalThis.chrome;
    const messages: unknown[] = [];
    Object.assign(globalThis, {
        fetch: async (input: string | URL | Request) => {
            assert.equal(String(input), `${YOSUPO_API_ORIGIN}/langs`);
            return new Response(
                JSON.stringify({
                    langs: [
                        { id: 'cpp17', name: 'C++17', version: 'GCC 15.2' },
                        { id: 'cpp', name: 'C++23', version: 'GCC 15.2' },
                        { id: 'pypy3', name: 'PyPy3', version: '7.3.9' },
                        {
                            id: 'rust',
                            name: 'Rust',
                            version: 'rustc 1.94.1 edition 2024',
                        },
                    ],
                }),
                { status: 200 },
            );
        },
        chrome: {
            runtime: {
                sendMessage: async (message: unknown) => {
                    messages.push(message);
                    return {
                        ok: true,
                        status: 200,
                        submissionId: '353173',
                    };
                },
            },
        },
    });
    try {
        const identity = identifyProblem(
            'https://judge.yosupo.jp/problem/static_range_sum',
        )!;
        const request = {
            protocolVersion: 1 as const,
            jobId: 'yosupo-submit',
            oj: identity.oj,
            problem: identity.problem,
            language: 'cpp' as const,
            sourceCode: 'int main() {}',
            sourceHash: 'hash',
            createdAt: new Date().toISOString(),
        };
        const adapter = new YosupoAdapter();
        const result = await adapter.submit(request, {
            document: parseHTML('<main></main>')
                .document as unknown as Document,
            location: { pathname: request.problem.url } as Location,
        });
        assert.deepEqual(messages, [
            {
                type: 'cph-yosupo-submit-main-world',
                jobId: request.jobId,
                language: 'cpp',
            },
        ]);
        assert.deepEqual(result, {
            jobId: request.jobId,
            submissionId: '353173',
            detailUrl: 'https://judge.yosupo.jp/submission/353173',
        });
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            chrome: previousChrome,
        });
    }
});

test('Library Checker status payload maps exact verdict, time and memory', () => {
    const receipt = {
        jobId: 'yosupo-status',
        submissionId: '353173',
        detailUrl: 'https://judge.yosupo.jp/submission/353173',
    };
    const judging = parseYosupoStatusPayload(
        { overview: { status: 'WJ', time: -1, memory: -1 } },
        receipt,
    );
    assert.equal(judging?.state, 'judging');
    assert.equal(judging?.timeMs, undefined);
    assert.equal(judging?.memoryBytes, undefined);
    const unassigned = parseYosupoStatusPayload(
        { overview: { status: '-', time: -1, memory: -1 } },
        receipt,
    );
    assert.equal(unassigned?.state, 'judging');
    assert.equal(unassigned?.verdict, '-');
    const progress = parseYosupoStatusPayload(
        { overview: { status: '0/12', time: -1, memory: -1 } },
        receipt,
    );
    assert.equal(progress?.state, 'judging');
    assert.equal(progress?.verdict, '0/12');
    assert.equal(progress?.testNumber, 0);
    assert.equal(progress?.testTotal, 12);
    const accepted = parseYosupoStatusPayload(
        { overview: { status: 'AC', time: 0.018, memory: 4358144 } },
        receipt,
    );
    assert.equal(accepted?.state, 'accepted');
    assert.equal(accepted?.verdict, 'AC');
    assert.equal(accepted?.timeMs, 18);
    assert.equal(accepted?.memoryBytes, 4358144);
    const wrongAnswer = parseYosupoStatusPayload(
        { overview: { status: 'WA', time: 0.024, memory: 5242880 } },
        receipt,
    );
    assert.equal(wrongAnswer?.state, 'rejected');
    assert.equal(wrongAnswer?.verdict, 'WA');
    assert.equal(wrongAnswer?.timeMs, 24);
    assert.equal(wrongAnswer?.memoryBytes, 5242880);
});

test('Library Checker ambiguous submit response enters recovery without a second post', async () => {
    const previousFetch = globalThis.fetch;
    const previousChrome = globalThis.chrome;
    Object.assign(globalThis, {
        fetch: async () =>
            new Response(
                JSON.stringify({
                    langs: [{ id: 'cpp', name: 'C++23', version: 'GCC 15.2' }],
                }),
                { status: 200 },
            ),
        chrome: {
            runtime: {
                sendMessage: async () => ({
                    ok: false,
                    status: 0,
                    error: 'Failed to fetch',
                }),
            },
        },
    });
    try {
        const identity = identifyProblem(
            'https://judge.yosupo.jp/problem/aplusb',
        )!;
        const result = await new YosupoAdapter().submit(
            {
                protocolVersion: 1,
                jobId: 'yosupo-ambiguous',
                oj: identity.oj,
                problem: identity.problem,
                language: 'cpp',
                sourceCode: 'int main() {}',
                sourceHash: 'hash',
                createdAt: new Date().toISOString(),
            },
            {
                document: parseHTML('<main></main>')
                    .document as unknown as Document,
                location: {} as Location,
            },
        );
        assert.equal(result, null);
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            chrome: previousChrome,
        });
    }
});

test('Library Checker lost-response recovery verifies language, time and source hash', async () => {
    const previousFetch = globalThis.fetch;
    const source = 'fn main() {}\n';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'yosupo-recover',
        oj: 'yosupo' as const,
        problem: {
            url: 'https://judge.yosupo.jp/problem/aplusb',
            id: 'aplusb',
            index: 'aplusb',
        },
        language: 'rust' as const,
        sourceCode: source,
        sourceHash: createHash('sha256').update(source).digest('hex'),
        createdAt: new Date('2026-08-24T00:00:00Z').toISOString(),
    };
    Object.assign(globalThis, {
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith('/submissions/42')) {
                return new Response(JSON.stringify({ source }), {
                    status: 200,
                });
            }
            return new Response(
                JSON.stringify({
                    submissions: [
                        {
                            id: 43,
                            problem_name: 'aplusb',
                            lang: 'cpp',
                            submission_time: '2026-08-24T00:00:01Z',
                        },
                        {
                            id: 42,
                            problem_name: 'aplusb',
                            lang: 'rust',
                            submission_time: '2026-08-24T00:00:02Z',
                        },
                    ],
                }),
                { status: 200 },
            );
        },
    });
    try {
        assert.deepEqual(
            await recoverYosupoReceiptOnce(request, '2026-08-24T00:00:00Z'),
            {
                jobId: request.jobId,
                submissionId: '42',
                detailUrl: 'https://judge.yosupo.jp/submission/42',
            },
        );
    } finally {
        Object.assign(globalThis, { fetch: previousFetch });
    }
});

test('LOJ adapter uses live languages and exact result fields', () => {
    const { document } = parseHTML(`<html><body>
      <div class="ui dropdown"><div class="menu">
        <div class="item" data-value="cpp">C++</div>
        <div class="item" data-value="python">Python</div>
        <div class="item" data-value="rust">Rust</div>
        <div class="item" data-value="c">C</div>
        <div class="item" data-value="java">Java</div>
      </div></div>
      <table><tbody><tr>
        <td class="_columnStatus_x">Accepted</td>
        <td class="_columnScore_x">100</td>
        <td class="_columnTime_x">12 ms</td>
        <td class="_columnMemory_x">2 MiB</td>
      </tr></tbody></table>
    </body></html>`);
    assert.deepEqual(collectLibreOjLanguages(document as unknown as Document), [
        { value: 'cpp', label: 'C++' },
        { value: 'python', label: 'Python' },
        { value: 'rust', label: 'Rust' },
        { value: 'c', label: 'C' },
        { value: 'java', label: 'Java' },
    ]);
    const portal = parseHTML(`<div class="menu transition visible">
      <div role="option" class="item" data-value="cpp"><span>C++</span></div>
      <div role="option" class="item" data-value="python"><span>Python</span></div>
      <div role="option" class="item" data-value="rust"><span>Rust</span></div>
      <div role="option" class="item" data-value="c"><span>C</span></div>
      <div role="option" class="item" data-value="java"><span>Java</span></div>
    </div>`).document;
    assert.deepEqual(collectLibreOjLanguages(portal as unknown as Document), [
        { value: 'cpp', label: 'C++' },
        { value: 'python', label: 'Python' },
        { value: 'rust', label: 'Rust' },
        { value: 'c', label: 'C' },
        { value: 'java', label: 'Java' },
    ]);
    const semanticUiWithoutDataValues = parseHTML(`
      <div class="menu transition visible">
        <div role="option" class="item"><span>C++</span></div>
        <div role="option" class="item"><span>Python</span></div>
        <div role="option" class="item"><span>Rust</span></div>
        <div role="option" class="item"><span>Java</span></div>
        <div role="option" class="item"><span>C</span></div>
        <div role="option" class="item" data-value="g++"><span>G++</span></div>
        <div role="option" class="item" data-value="2021"><span>2021</span></div>
      </div>`).document;
    assert.deepEqual(
        collectLibreOjLanguages(
            semanticUiWithoutDataValues as unknown as Document,
        ),
        [
            { value: 'cpp', label: 'C++' },
            { value: 'python', label: 'Python' },
            { value: 'rust', label: 'Rust' },
            { value: 'java', label: 'Java' },
            { value: 'c', label: 'C' },
        ],
    );
    const adapter = new LibreOjAdapter();
    const identity = identifyProblem('https://loj.ac/p/1')!;
    assert.equal(
        adapter.resolveSubmitUrl({
            protocolVersion: 1,
            jobId: 'loj',
            oj: identity.oj,
            problem: identity.problem,
            language: 'cpp',
            sourceCode: '',
            sourceHash: '',
            createdAt: new Date(0).toISOString(),
        }),
        'https://loj.ac/p/1',
    );
    const receipt = {
        jobId: 'loj',
        submissionId: '42',
        detailUrl: 'https://loj.ac/s/42',
    };
    assert.deepEqual(
        parseLibreOjStatusDocument(document as unknown as Document, receipt),
        {
            protocolVersion: 1,
            jobId: 'loj',
            state: 'accepted',
            submissionId: '42',
            verdict: 'Accepted',
            score: 100,
            timeMs: 12,
            memoryBytes: 2 * 1024 * 1024,
            detailUrl: 'https://loj.ac/s/42',
        },
    );
    assert.equal(
        parseLibreOjCapture(
            {
                results: {
                    '42': {
                        meta: {
                            id: 42,
                            status: 'Accepted',
                            score: 100,
                            timeUsed: 8,
                            memoryUsed: 512,
                        },
                        progress: { progressType: 'Finished' },
                    },
                },
            },
            receipt,
        )?.memoryBytes,
        512 * 1024,
    );
});

test('LOJ waits for its asynchronously mounted language menu', async () => {
    const { document } = parseHTML(`<div class="ui dropdown">
      <div class="text">C++</div><div id="language-menu" class="menu"></div>
    </div>`);
    setTimeout(() => {
        const menu = document.querySelector('#language-menu');
        if (menu) {
            menu.innerHTML = `<div role="option" class="item" data-value="cpp">C++</div>
              <div role="option" class="item" data-value="python">Python</div>
              <div role="option" class="item" data-value="rust">Rust</div>`;
        }
    }, 20);
    const options = await new LibreOjAdapter().loadLanguages({
        document: document as unknown as Document,
        location: {} as Location,
    });
    assert.deepEqual(options, [
        { value: 'cpp', label: 'C++' },
        { value: 'python', label: 'Python' },
        { value: 'rust', label: 'Rust' },
    ]);
});

test('VJudge adapter keeps origin and maps its result payload', () => {
    const adapter = new VirtualJudgeAdapter();
    const identity = identifyProblem('https://vjudge.net/problem/UVA-100')!;
    assert.equal(
        adapter.resolveSubmitUrl({
            protocolVersion: 1,
            jobId: 'vj',
            oj: identity.oj,
            problem: identity.problem,
            language: 'cpp',
            sourceCode: '',
            sourceHash: '',
            createdAt: new Date(0).toISOString(),
        }),
        'https://vjudge.net/problem/UVA-100',
    );
    assert.deepEqual(
        parseVirtualJudgePayload(
            {
                runId: 99,
                processing: false,
                status: 'Accepted',
                runtime: 31,
                memory: 2048,
            },
            {
                jobId: 'vj',
                submissionId: '99',
                detailUrl: 'https://vjudge.net/solution/99',
            },
        ),
        {
            protocolVersion: 1,
            jobId: 'vj',
            state: 'accepted',
            submissionId: '99',
            verdict: 'Accepted',
            timeMs: 31,
            memoryBytes: 2048 * 1024,
            detailUrl: 'https://vjudge.net/solution/99',
        },
    );
});

test('Codeforces submit URLs preserve contest and gym context', () => {
    const adapter = new CodeforcesAdapter();
    const contest = identifyProblem(
        'https://codeforces.com/contest/123/problem/A',
    )!;
    assert.equal(
        adapter.resolveSubmitUrl({
            protocolVersion: 1,
            jobId: 'a',
            oj: contest.oj,
            problem: contest.problem,
            language: 'cpp',
            sourceCode: 'x',
            sourceHash: 'h',
            createdAt: new Date(0).toISOString(),
        }),
        'https://codeforces.com/contest/123/submit',
    );
});

test('Luogu contest URL stays in contest context', () => {
    const adapter = new LuoguAdapter();
    const value = identifyProblem(
        'https://www.luogu.com.cn/contest/9/problem/P1000',
    )!;
    assert.equal(
        adapter.resolveSubmitUrl({
            protocolVersion: 1,
            jobId: 'b',
            oj: value.oj,
            problem: value.problem,
            language: 'rust',
            sourceCode: 'x',
            sourceHash: 'h',
            createdAt: new Date(0).toISOString(),
        }),
        'https://www.luogu.com.cn/contest/9/problem/P1000',
    );
});

test('Luogu reads accepted languages from live page context and config', () => {
    const document = parseHTML(
        `<meta name="csrf-token" content="token"><script id="lentille-context" type="application/json">${JSON.stringify(
            {
                user: { uid: 1 },
                data: {
                    problem: { acceptLanguages: [12, 27, 34] },
                },
            },
        )}</script>`,
    ).document as unknown as Document;
    assert.deepEqual(
        readLuoguPageContext(document)?.problem?.acceptLanguages,
        [12, 27, 34],
    );
    assert.deepEqual(readLuoguPageContext(document)?.user, { uid: 1 });
    const options = luoguLanguageOptions(
        {
            CodeLanguage: {
                12: { id: 12, name: 'C++17', disabled: false },
                27: { id: 27, name: 'C++20', disabled: false },
                34: { id: 34, name: 'C++23', disabled: false },
                99: { id: 99, name: 'C++26', disabled: false },
            },
        },
        [12, 27, 34],
    );
    assert.equal(
        new LuoguAdapter().selectLanguage('cpp', options)?.value,
        '34',
    );
});

test('Luogu submits through the live API and returns its exact record id', async () => {
    const previousFetch = globalThis.fetch;
    const calls: Array<{ input: string; init?: RequestInit }> = [];
    Object.assign(globalThis, {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            calls.push({ input: url, init });
            if (url === '/_lfe/config') {
                return new Response(
                    JSON.stringify({
                        CodeLanguage: {
                            34: {
                                id: 34,
                                name: 'C++23',
                                disabled: false,
                                canO2: true,
                            },
                        },
                    }),
                    { status: 200 },
                );
            }
            if (url === 'https://www.luogu.com.cn/record/88001') {
                return new Response(
                    JSON.stringify({ template: 'record.show' }),
                    { status: 200 },
                );
            }
            return new Response(JSON.stringify({ data: { rid: 88001 } }), {
                status: 200,
            });
        },
    });
    try {
        const document = parseHTML(
            `<meta name="csrf-token" content="csrf-live"><script id="lentille-context" type="application/json">${JSON.stringify(
                {
                    user: { uid: 1 },
                    data: {
                        problem: { acceptLanguages: [34] },
                    },
                },
            )}</script>`,
        ).document as unknown as Document;
        const receipt = await new LuoguAdapter().submit(
            {
                protocolVersion: 1,
                jobId: 'luogu-live',
                oj: 'luogu',
                problem: {
                    url: 'https://www.luogu.com.cn/problem/P1000',
                    id: 'P1000',
                },
                language: 'cpp',
                sourceCode: 'int main(){}',
                sourceHash: 'hash',
                createdAt: new Date().toISOString(),
            },
            {
                document,
                location: {
                    href: 'https://www.luogu.com.cn/problem/P1000',
                } as Location,
            },
        );
        assert.equal(receipt?.submissionId, '88001');
        assert.equal(
            calls[1].input,
            'https://www.luogu.com.cn/fe/api/problem/submit/P1000',
        );
        assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
            lang: 34,
            code: 'int main(){}',
            enableO2: 1,
        });
        assert.equal(
            (calls[1].init?.headers as Record<string, string>)['x-csrf-token'],
            'csrf-live',
        );
    } finally {
        Object.assign(globalThis, { fetch: previousFetch });
    }
});

test('洛谷只接受正整数评测记录编号', () => {
    assert.equal(parseLuoguSubmissionId(88001), '88001');
    assert.equal(parseLuoguSubmissionId(' 88002 '), '88002');
    assert.equal(parseLuoguSubmissionId(0), null);
    assert.equal(parseLuoguSubmissionId(''), null);
    assert.equal(parseLuoguSubmissionId(-1), null);
    assert.equal(parseLuoguSubmissionId(1.5), null);
});

test('洛谷只把明确的验证码异常归类为人工验证', () => {
    assert.equal(
        isLuoguCaptchaChallenge({
            data: { errorType: 'App\\ValidationError' },
        }),
        false,
    );
    assert.equal(
        isLuoguCaptchaChallenge({
            data: { errorType: 'App\\InvalidCaptchaException' },
        }),
        true,
    );
    assert.match(
        describeLuoguFailure({
            ok: false,
            status: 422,
            payload: {
                data: {
                    errorType: 'App\\ValidationError',
                    errorMessage: 'lang 参数无效',
                },
            },
        }),
        /ValidationError.*lang 参数无效/,
    );
});

test('洛谷记录状态只读取明确 JSON 状态码，不把页面标题当 verdict', () => {
    const receipt = {
        jobId: 'luogu-status',
        submissionId: '294296266',
        detailUrl: 'https://www.luogu.com.cn/record/294296266',
    };
    assert.equal(
        parseLuoguRecordResponse(
            JSON.stringify({ data: { record: { status: 12 } } }),
            receipt,
        ).state,
        'accepted',
    );
    const previousParser = globalThis.DOMParser;
    try {
        Object.assign(globalThis, { DOMParser });
        const shell = parseLuoguRecordResponse(
            '<html><head><title>R294296266 - 洛谷</title></head><body></body></html>',
            receipt,
        );
        assert.equal(shell.state, 'judging');
        assert.equal(shell.verdict, 'Judging');
    } finally {
        Object.assign(globalThis, { DOMParser: previousParser });
    }
});

test('AtCoder submit form dynamically selects task and newest language', async () => {
    const { document, window } = parseHTML(fixture('atcoder-submit.html'));
    const previousEvent = globalThis.Event;
    Object.assign(globalThis, { Event: window.Event });
    try {
        let clicked = false;
        const submit = document.querySelector('button[type="submit"]');
        submit?.insertAdjacentHTML(
            'beforebegin',
            '<div class="submit">Submit wrapper</div>',
        );
        submit?.addEventListener('click', (event) => {
            clicked = true;
            event.preventDefault();
        });
        const identity = identifyProblem(
            'https://atcoder.jp/contests/abc350/tasks/abc350_a',
        )!;
        await new AtCoderAdapter().submit(
            {
                protocolVersion: 1,
                jobId: 'atcoder',
                oj: identity.oj,
                problem: identity.problem,
                language: 'cpp',
                sourceCode: 'int main() {}',
                sourceHash: 'hash',
                createdAt: new Date(0).toISOString(),
            },
            {
                document: document as unknown as Document,
                location: {
                    href: 'https://atcoder.jp/contests/abc350/submit',
                } as Location,
            },
        );
        assert.equal(
            document.querySelector<HTMLSelectElement>(
                'select[name="data.LanguageId"]',
            )?.value,
            '5002',
        );
        assert.equal(
            document.querySelector<HTMLTextAreaElement>('#sourceCode')?.value,
            'int main() {}',
        );
        assert.equal(clicked, true);
    } finally {
        Object.assign(globalThis, { Event: previousEvent });
    }
});

test('AtCoder receipt and status are tied to the exact submission', () => {
    const identity = identifyProblem(
        'https://atcoder.jp/contests/abc350/tasks/abc350_a',
    )!;
    const request = {
        protocolVersion: 1 as const,
        jobId: 'atcoder-status',
        oj: identity.oj,
        problem: identity.problem,
        language: 'cpp' as const,
        sourceCode: 'x',
        sourceHash: 'h',
        createdAt: new Date(0).toISOString(),
    };
    const receipt = findAtCoderReceipt(request, {
        pathname: '/contests/abc350/submissions/9001',
    } as Location);
    assert.equal(receipt?.submissionId, '9001');
    assert.equal(
        findAtCoderReceipt(request, {
            pathname: '/contests/abc351/submissions/9001',
        } as Location),
        null,
    );
    const event = parseAtCoderStatusDocument(
        parseHTML(fixture('atcoder-status.html'))
            .document as unknown as Document,
        receipt!,
    );
    assert.equal(event?.state, 'rejected');
    assert.equal(event?.timeMs, 23);
    assert.equal(event?.memoryBytes, 2048 * 1024);

    const previousParser = globalThis.DOMParser;
    Object.assign(globalThis, { DOMParser });
    try {
        const live = parseAtCoderStatusPayload(
            {
                Result: {
                    '9001': {
                        Html: '<td><span class="label">WA</span></td><td>1 ms</td><td>3584 KiB</td>',
                        Interval: 750,
                    },
                },
            },
            receipt!,
        );
        assert.equal(live.event?.timeMs, 1);
        assert.equal(live.event?.memoryBytes, 3584 * 1024);
        assert.equal(live.interval, 750);

        const progress = parseAtCoderStatusPayload(
            {
                Result: {
                    '9001': {
                        Html: '<td><span data-original-title="1/7">1/7</span></td>',
                        Interval: 2000,
                    },
                },
            },
            receipt!,
        );
        assert.equal(progress.event?.state, 'judging');
        assert.equal(progress.event?.verdict, '1/7');
        assert.equal(progress.event?.testNumber, 1);
        assert.equal(progress.event?.testTotal, 7);

        const terminalAfterProgress = parseAtCoderStatusPayload(
            {
                Result: {
                    '9001': {
                        Html: '<td><span data-original-title="1/7">1/7</span></td><td><span class="label" data-original-title="Time Limit Exceeded">TLE</span></td><td>2000 ms</td><td>3584 KiB</td>',
                    },
                },
            },
            receipt!,
        );
        assert.equal(terminalAfterProgress.event?.state, 'rejected');
        assert.equal(
            terminalAfterProgress.event?.verdict,
            'Time Limit Exceeded',
        );
        assert.equal(terminalAfterProgress.event?.testNumber, 1);
        assert.equal(terminalAfterProgress.event?.testTotal, 7);
        assert.equal(terminalAfterProgress.event?.timeMs, 2000);

        const knownVerdictDuringProgress = parseAtCoderStatusPayload(
            {
                Result: {
                    '9001': {
                        Html: '<td><span data-original-title="TLE (1/7)">TLE (1/7)</span></td>',
                    },
                },
            },
            receipt!,
        );
        assert.equal(knownVerdictDuringProgress.event?.state, 'rejected');
        assert.equal(knownVerdictDuringProgress.event?.verdict, 'TLE');
        assert.equal(knownVerdictDuringProgress.event?.testNumber, 1);
        assert.equal(knownVerdictDuringProgress.event?.testTotal, 7);
    } finally {
        Object.assign(globalThis, { DOMParser: previousParser });
    }
});

test('AtCoder lost response recovery verifies the submitted source hash', async () => {
    const identity = identifyProblem(
        'https://atcoder.jp/contests/abc350/tasks/abc350_a',
    )!;
    const sourceCode = 'int main() { return 0; }';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'atcoder-recover',
        oj: identity.oj,
        problem: identity.problem,
        language: 'cpp' as const,
        sourceCode,
        sourceHash: createHash('sha256').update(sourceCode).digest('hex'),
        createdAt: new Date(1700000000000).toISOString(),
    };
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith('/submissions/9001')) {
                return new Response(
                    `<pre id="submission-code">${sourceCode}\n</pre>`,
                    { status: 200 },
                );
            }
            return new Response(
                `<table><tr><td><time>2023-11-15 07:13:20+0900</time></td>
                 <td><a href="/contests/abc350/tasks/abc350_a">A</a></td>
                 <td><a href="/contests/abc350/submissions/9001">9001</a></td></tr></table>`,
                { status: 200 },
            );
        },
    });
    try {
        const receipt = await new AtCoderAdapter().recoverReceipt(
            request,
            {
                document: parseHTML('<html></html>')
                    .document as unknown as Document,
                location: {} as Location,
            },
            request.createdAt,
        );
        assert.equal(receipt?.submissionId, '9001');
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

test('AtCoder parses its text-only timestamps and removes one display newline', async () => {
    assert.equal(
        parseAtCoderTimestamp('2023-11-15 07:13:20+0900'),
        1700000000000,
    );
    const source = 'int main() {}';
    const expected = createHash('sha256').update(source).digest('hex');
    assert.equal(
        await atCoderDisplayedSourceMatchesHash(`${source}\n`, expected),
        true,
    );
    assert.equal(
        await atCoderDisplayedSourceMatchesHash(`${source}\n\n`, expected),
        false,
    );
});

test('AtCoder recovery excludes identical submissions older than this attempt', () => {
    const request = {
        protocolVersion: 1 as const,
        jobId: 'atcoder-window',
        oj: 'atcoder' as const,
        problem: {
            url: 'https://atcoder.jp/contests/abc350/tasks/abc350_a',
            id: 'abc350_a',
            contestId: 'abc350',
            index: 'a',
        },
        language: 'cpp' as const,
        sourceCode: 'int main(){}',
        sourceHash: 'hash',
        createdAt: '2026-08-20T20:00:00.000Z',
    };
    const document = parseHTML(`
        <table>
          <tr><td><time datetime="2026-08-20T20:00:01.000Z"></time></td><td><a href="/contests/abc350/tasks/abc350_a">A</a></td><td><a href="/contests/abc350/submissions/9002">9002</a></td></tr>
          <tr><td><time datetime="2026-08-20T19:59:00.000Z"></time></td><td><a href="/contests/abc350/tasks/abc350_a">A</a></td><td><a href="/contests/abc350/submissions/9001">9001</a></td></tr>
        </table>
    `).document as unknown as Document;
    assert.deepEqual(
        collectAtCoderCandidates(
            document,
            request,
            '2026-08-20T20:00:00.000Z',
        ).map((item) => item.submissionId),
        ['9002'],
    );
});

test('QOJ single-source form uses its live language list and exact receipt', async () => {
    const { document, window } = parseHTML(fixture('qoj-submit.html'));
    const previousEvent = globalThis.Event;
    Object.assign(globalThis, { Event: window.Event });
    try {
        let clicked = false;
        document.querySelector('button')?.addEventListener('click', (event) => {
            clicked = true;
            event.preventDefault();
        });
        const identity = identifyProblem('https://qoj.ac/problem/112')!;
        const request = {
            protocolVersion: 1 as const,
            jobId: 'qoj',
            oj: identity.oj,
            problem: identity.problem,
            language: 'rust' as const,
            sourceCode: 'fn main() {}',
            sourceHash: 'h',
            createdAt: new Date(0).toISOString(),
        };
        await new QojAdapter().submit(request, {
            document: document as unknown as Document,
            location: {} as Location,
        });
        assert.equal(
            document.querySelector<HTMLSelectElement>('select')?.value,
            'Rust2021',
        );
        assert.equal(
            document.querySelector<HTMLTextAreaElement>('textarea')?.value,
            request.sourceCode,
        );
        assert.equal(clicked, true);
        const receipt = findQojReceipt(request, {
            pathname: '/submission/7001',
            origin: 'https://qoj.ac',
        } as Location)!;
        const event = parseQojStatusDocument(
            parseHTML(fixture('qoj-status.html'))
                .document as unknown as Document,
            receipt,
        );
        assert.equal(event?.state, 'accepted');
        assert.equal(event?.verdict, '100 ✓');
        assert.equal(event?.timeMs, 84);
        assert.equal(event?.memoryBytes, 64 * 1024 * 1024);
    } finally {
        Object.assign(globalThis, { Event: previousEvent });
    }
});

test('UOJ reuses the QOJ form adapter without changing site origin', () => {
    const identity = identifyProblem('https://uoj.ac/problem/1')!;
    const request = {
        protocolVersion: 1 as const,
        jobId: 'uoj',
        oj: identity.oj,
        problem: identity.problem,
        language: 'cpp' as const,
        sourceCode: 'int main() {}',
        sourceHash: 'h',
        createdAt: new Date(0).toISOString(),
    };
    const adapter = new QojAdapter();
    assert.equal(adapter.matches(new URL(request.problem.url)), true);
    assert.equal(adapter.resolveSubmitUrl(request), 'https://uoj.ac/problem/1');
    assert.equal(
        findQojReceipt(request, {
            pathname: '/submission/99',
            origin: 'https://uoj.ac',
        } as Location)?.detailUrl,
        'https://uoj.ac/submission/99',
    );
});

test('UOJ current single-source form selects newest C++ and clicks submit', async () => {
    const { document, window } = parseHTML(`<form id="form-answer">
      <input name="answer_answer_upload_type" value="editor">
      <select name="answer_answer_language">
        <option value="C++">语言：C++ 03</option>
        <option value="C++11">语言：C++ 11</option>
        <option value="C++14">语言：C++ 14</option>
        <option value="C++17">语言：C++ 17</option>
        <option value="C++20">语言：C++ 20</option>
        <option value="Python3">语言：Python 3</option>
      </select>
      <textarea name="answer_answer_editor"></textarea>
      <button type="submit" id="button-submit-answer" name="submit-answer" value="answer">提交</button>
    </form>`);
    const previousEvent = globalThis.Event;
    Object.assign(globalThis, { Event: window.Event });
    try {
        let clicked = false;
        document.querySelector('button')?.addEventListener('click', (event) => {
            clicked = true;
            event.preventDefault();
        });
        const identity = identifyProblem('https://uoj.ac/problem/1')!;
        await new QojAdapter().submit(
            {
                protocolVersion: 1,
                jobId: 'uoj-live-form',
                oj: identity.oj,
                problem: identity.problem,
                language: 'cpp',
                sourceCode: 'int main() { return 0; }',
                sourceHash: 'h',
                createdAt: new Date(0).toISOString(),
            },
            {
                document: document as unknown as Document,
                location: {} as Location,
            },
        );
        assert.equal(document.querySelector('select')?.value, 'C++20');
        assert.equal(
            document.querySelector('textarea')?.value,
            'int main() { return 0; }',
        );
        assert.equal(clicked, true);
    } finally {
        Object.assign(globalThis, { Event: previousEvent });
    }
});

test('QOJ reads the signed-in username from current and legacy profile links', () => {
    assert.equal(
        extractQojUsername(
            parseHTML('<a href="/user/profile/fixture_user">me</a>')
                .document as unknown as Document,
        ),
        'fixture_user',
    );
    assert.equal(
        extractQojUsername(
            parseHTML('<a href="/profile/legacy_user">me</a>')
                .document as unknown as Document,
        ),
        'legacy_user',
    );
});

test('QOJ extracts the exact receipt from its successful submissions redirect', () => {
    const request = {
        protocolVersion: 1 as const,
        jobId: 'qoj-redirect',
        oj: 'qoj' as const,
        problem: { url: 'https://qoj.ac/problem/55', id: '55' },
        language: 'python' as const,
        sourceCode: '',
        sourceHash: 'hash',
        createdAt: new Date().toISOString(),
    };
    const document = parseHTML(`
      <header><a href="/user/profile/fixture_user">fixture_user</a></header>
      <table><tbody>
        <tr><td><a href="/submission/9002">#9002</a></td><td><a href="/problem/56">#56</a></td><td><a href="/user/profile/other">other</a></td><td>Python3</td></tr>
        <tr><td><a href="/submission/9001">#9001</a></td><td><a href="/problem/55">#55</a></td><td><a href="/user/profile/fixture_user">fixture_user</a></td><td>Python3</td></tr>
      </tbody></table>`).document as unknown as Document;
    assert.equal(
        findQojReceiptInList(request, document, {
            pathname: '/submissions',
        } as Location)?.submissionId,
        '9001',
    );
    assert.equal(
        findQojReceiptInList(request, document, {
            pathname: '/problem/55',
        } as Location),
        null,
    );
});

test('QOJ status parser stays on the exact submission row', () => {
    const document = parseHTML(`
      <table><thead><tr><th>ID</th><th>Result</th><th>Used Time</th><th>Used Memory</th></tr></thead><tbody>
        <tr><td><a href="/submission/7000">#7000</a></td><td><a class="uoj-score">100</a></td><td>1ms</td><td>1kb</td></tr>
        <tr><td><a href="/submission/7001">#7001</a></td><td><a class="small">Wrong Answer</a></td><td>31ms</td><td>4096kb</td></tr>
      </tbody></table>`).document as unknown as Document;
    const event = parseQojStatusDocument(document, {
        jobId: 'qoj-row',
        submissionId: '7001',
        detailUrl: 'https://qoj.ac/submission/7001',
    });
    assert.equal(event?.state, 'rejected');
    assert.equal(event?.verdict, 'Wrong Answer');
    assert.equal(event?.timeMs, 31);
    assert.equal(event?.memoryBytes, 4096 * 1024);
});

test('UOJ partial score is preserved as a confirmed rejected score', () => {
    const document = parseHTML(`<table><tbody><tr>
      <td><a href="/submission/870996">#870996</a></td>
      <td><a class="uoj-score">90</a></td>
    </tr></tbody></table>`).document as unknown as Document;
    const event = parseQojStatusDocument(document, {
        jobId: 'uoj-partial',
        submissionId: '870996',
        detailUrl: 'https://uoj.ac/submission/870996',
    });
    assert.equal(event?.state, 'rejected');
    assert.equal(event?.verdict, '90');
    assert.equal(event?.score, 90);
});

test('QOJ resource parser never guesses from an unlabelled row', () => {
    const document = parseHTML(`
      <table><tbody>
        <tr><td><a href="/submission/7001">#7001</a></td><td><a class="uoj-score">100 ✓</a></td><td>55000ms</td><td>12192kb</td></tr>
      </tbody></table>`).document as unknown as Document;
    const event = parseQojStatusDocument(document, {
        jobId: 'qoj-unlabelled',
        submissionId: '7001',
        detailUrl: 'https://qoj.ac/submission/7001',
    });
    assert.equal(event?.state, 'accepted');
    assert.equal(event?.timeMs, undefined);
    assert.equal(event?.memoryBytes, undefined);
});

test('QOJ accepts the current AC checkmark status', () => {
    const document = parseHTML(`
      <table><tbody>
        <tr><td><a href="/submission/7001">#7001</a></td><td><a class="uoj-score">AC ✓</a></td></tr>
      </tbody></table>
      <div class="uoj-status-details-text-div">Judged!</div>`)
        .document as unknown as Document;
    const event = parseQojStatusDocument(document, {
        jobId: 'qoj-ac-checkmark',
        submissionId: '7001',
        detailUrl: 'https://qoj.ac/submission/7001',
    });
    assert.equal(event?.state, 'accepted');
    assert.equal(event?.verdict, 'AC ✓');
});

test('QOJ native result polling is throttled without changing unrelated timers', () => {
    const previousWindow = globalThis.window;
    const delays: Array<number | undefined> = [];
    const fakeWindow = {
        setTimeout(
            _handler: TimerHandler,
            timeout?: number,
            ..._arguments: unknown[]
        ) {
            delays.push(timeout);
            return delays.length;
        },
    } as unknown as Window;
    Object.assign(globalThis, { window: fakeWindow });
    try {
        const serializedInstall = Function(
            `return (${installQojNativePollingThrottle.toString()})`,
        )() as typeof installQojNativePollingThrottle;
        assert.equal(serializedInstall(2_000), true);
        assert.equal(serializedInstall(2_000), false);
        const qojUpdate = function update(): string {
            return '/submission-status-details update_judgement_status_list';
        };
        window.setTimeout(qojUpdate, 500);
        window.setTimeout(function unrelated() {}, 500);
        assert.deepEqual(delays, [2_000, 500]);
    } finally {
        Object.assign(globalThis, { window: previousWindow });
    }
});

test('confirmed receipts suppress only the expected QOJ navigation abort', () => {
    const receiptDiagnostic = {
        events: [],
        diagnosticTimeline: [
            {
                timestamp: new Date(0).toISOString(),
                stage: 'tracking_started',
                detail: 'submissionId=2875089;detail=/submission/2875089',
            },
        ],
    };
    assert.equal(hasConfirmedSubmissionReceipt(receiptDiagnostic), true);
    assert.equal(
        shouldIgnoreSubmissionNavigationError(
            'net::ERR_ABORTED',
            receiptDiagnostic,
        ),
        true,
    );
    assert.equal(
        shouldIgnoreSubmissionNavigationError(
            'net::ERR_CONNECTION_RESET',
            receiptDiagnostic,
        ),
        false,
    );
    assert.equal(
        shouldIgnoreSubmissionNavigationError('net::ERR_ABORTED', {
            events: [],
            diagnosticTimeline: [],
        }),
        false,
    );
});

test('QOJ live judging status wins over partial score and resource totals', () => {
    const document = parseHTML(`
      <table><tbody>
        <tr><td><a href="/submission/7001">#7001</a></td><td><a class="uoj-score">100 ✓</a></td><td>55000ms</td><td>12268kb</td></tr>
        <tr id="status_details_7001"><td><div class="uoj-status-details-text-div">Judging test #12</div></td></tr>
      </tbody></table>`).document as unknown as Document;
    const event = parseQojStatusDocument(document, {
        jobId: 'qoj-live',
        submissionId: '7001',
        detailUrl: 'https://qoj.ac/submission/7001',
    });
    assert.equal(event?.state, 'judging');
    assert.equal(event?.verdict, 'Judging test #12');
    assert.equal(event?.testNumber, 12);
    assert.equal(event?.timeMs, undefined);
    assert.equal(event?.memoryBytes, undefined);
});

test('QOJ lost-response recovery filters by user and verifies source hash', async () => {
    const sourceCode = 'int main() { return 0; }';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'qoj-recover',
        oj: 'qoj' as const,
        problem: {
            url: 'https://qoj.ac/problem/112',
            id: '112',
        },
        language: 'cpp' as const,
        sourceCode,
        sourceHash: createHash('sha256').update(sourceCode).digest('hex'),
        createdAt: new Date(1700000000000).toISOString(),
    };
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    const requested: string[] = [];
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            requested.push(url);
            if (/\/submission\/(?:7001|6999)$/.test(url)) {
                return new Response(
                    `<div class="card-body"><pre><code class="sh_cpp">${sourceCode}\n</code></pre></div>`,
                    { status: 200 },
                );
            }
            return new Response(
                `<table>
                  <tr><td><a href="/submission/7001">#7001</a></td></tr>
                  <tr><td><a href="/submission/6999">#6999</a></td></tr>
                </table>`,
                { status: 200 },
            );
        },
    });
    try {
        const receipt = await recoverQojReceiptOnce(
            request,
            request.createdAt,
            'fixture_user',
        );
        assert.equal(receipt?.submissionId, '7001');
        assert.match(requested[0], /problem_id=112&submitter=fixture_user$/);
        assert.deepEqual(
            qojSourceBlocks(
                parseHTML(
                    `<div class="card-body"><pre><code class="sh_cpp">${sourceCode}</code></pre></div>`,
                ).document as unknown as Document,
            ),
            [sourceCode],
        );
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

test('QOJ contest recovery checks the contest submission list before the global list', async () => {
    const sourceCode = 'int main() { return 0; }';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'qoj-contest-recover',
        oj: 'qoj' as const,
        problem: {
            url: 'https://qoj.ac/contest/3387/problem/15429',
            id: '15429',
            contestId: '3387',
            index: '15429',
        },
        language: 'cpp' as const,
        sourceCode,
        sourceHash: createHash('sha256').update(sourceCode).digest('hex'),
        createdAt: new Date(1700000000000).toISOString(),
    };
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    const requested: string[] = [];
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            requested.push(url);
            if (url.endsWith('/submission/8001')) {
                return new Response(
                    `<pre><code class="sh_cpp">${sourceCode}\n</code></pre>`,
                    { status: 200 },
                );
            }
            if (url.includes('/contest/3387/submissions?')) {
                return new Response(
                    '<table><tr><td><a href="/submission/8001/">#8001</a></td></tr></table>',
                    { status: 200 },
                );
            }
            return new Response('<table></table>', { status: 200 });
        },
    });
    try {
        const receipt = await recoverQojReceiptOnce(
            request,
            request.createdAt,
            'contest_user',
        );
        assert.equal(receipt?.submissionId, '8001');
        assert.match(
            requested[0],
            /\/contest\/3387\/submissions\?problem_id=15429&submitter=contest_user$/,
        );
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

test('QOJ recovery stops after the newest exact source match', async () => {
    const sourceCode = 'int main() { return 0; }';
    const request = {
        protocolVersion: 1 as const,
        jobId: 'qoj-newest-recover',
        oj: 'qoj' as const,
        problem: {
            url: 'https://qoj.ac/contest/3922/problem/18888',
            id: '18888',
            contestId: '3922',
            index: '18888',
        },
        language: 'cpp' as const,
        sourceCode,
        sourceHash: createHash('sha256').update(sourceCode).digest('hex'),
        createdAt: new Date(1700000000000).toISOString(),
    };
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    const requested: string[] = [];
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            requested.push(url);
            if (url.endsWith('/submission/9002')) {
                return new Response(
                    `<pre><code class="sh_cpp">${sourceCode}\n</code></pre>`,
                    { status: 200 },
                );
            }
            if (url.endsWith('/submission/9001')) {
                throw new Error('Older candidates must not delay recovery.');
            }
            if (url.includes('/contest/3922/submissions?')) {
                return new Response(
                    `<table>
                      <tr><td><a href="/submission/9002/">#9002</a></td></tr>
                      <tr><td><a href="/submission/9001/">#9001</a></td></tr>
                    </table>`,
                    { status: 200 },
                );
            }
            return new Response('<table></table>', { status: 200 });
        },
    });
    try {
        const receipt = await recoverQojReceiptOnce(
            request,
            request.createdAt,
            'contest_user',
        );
        assert.equal(receipt?.submissionId, '9002');
        assert.equal(
            requested.some((url) => url.endsWith('/submission/9001')),
            false,
        );
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

test('QOJ source verification removes exactly its synthetic display newline', async () => {
    const withoutNewline = 'int main() {}';
    const withNewline = 'int main() {}\n';
    const hashWithout = createHash('sha256')
        .update(withoutNewline)
        .digest('hex');
    const hashWith = createHash('sha256').update(withNewline).digest('hex');
    assert.equal(
        await qojDisplayedSourceMatchesHash(`${withoutNewline}\n`, hashWithout),
        true,
    );
    assert.equal(
        await qojDisplayedSourceMatchesHash(`${withNewline}\n`, hashWith),
        true,
    );
    assert.equal(
        await qojDisplayedSourceMatchesHash(
            `${withoutNewline}\n\n`,
            hashWithout,
        ),
        false,
    );
});

test('PTA SPA submission fills compiler/editor and tracks its record', async () => {
    const { document, window } = parseHTML(fixture('pta-submit.html'));
    const previousEvent = globalThis.Event;
    const previousInputEvent = globalThis.InputEvent;
    const previousMouseEvent = globalThis.MouseEvent;
    Object.assign(globalThis, {
        Event: window.Event,
        InputEvent: window.InputEvent ?? window.Event,
        MouseEvent: window.MouseEvent ?? window.Event,
    });
    try {
        let submitted = false;
        let selected = '';
        document
            .querySelector('[data-compiler="PYPY3"]')
            ?.addEventListener('click', () => (selected = 'PYPY3'));
        Array.from(document.querySelectorAll('button'))
            .at(-1)
            ?.addEventListener('click', () => (submitted = true));
        const identity = identifyProblem(
            'https://pintia.cn/problem-sets/100/exam/problems/200',
        )!;
        const request = {
            protocolVersion: 1 as const,
            jobId: 'pta',
            oj: identity.oj,
            problem: identity.problem,
            language: 'python' as const,
            sourceCode: 'print(1)',
            sourceHash: 'h',
            createdAt: new Date(0).toISOString(),
        };
        const adapter = new PtaAdapter();
        const languages = await adapter.loadLanguages({
            document: document as unknown as Document,
            location: {
                href: 'https://pintia.cn/problem-sets/100/exam/problems/200',
            } as Location,
        });
        assert.equal(adapter.selectLanguage('c', languages)?.value, 'GCC');
        assert.equal(adapter.selectLanguage('java', languages)?.value, 'JAVAC');
        assert.equal(
            adapter.resolveSubmitUrl(request),
            'https://pintia.cn/problem-sets/100/exam/problems/type/7?problemSetProblemId=200',
        );
        await adapter.submit(request, {
            document: document as unknown as Document,
            location: {
                href: 'https://pintia.cn/problem-sets/100/exam/problems/200',
            } as Location,
        });
        assert.equal(selected, 'PYPY3');
        assert.equal(
            document.querySelector<HTMLElement>('.cm-content')?.textContent,
            'print(1)',
        );
        assert.equal(submitted, true);
        const statusDocument = parseHTML(fixture('pta-status.html'))
            .document as unknown as Document;
        const receipt = findPtaReceipt(request, statusDocument, {
            pathname: '/problem-sets/100/exam/submissions/pta-9001',
        } as Location)!;
        const event = parsePtaStatusDocument(statusDocument, receipt);
        assert.equal(event?.state, 'rejected');
        assert.equal(event?.testNumber, 5);
        assert.equal(event?.memoryBytes, 2048 * 1024);
    } finally {
        Object.assign(globalThis, {
            Event: previousEvent,
            InputEvent: previousInputEvent,
            MouseEvent: previousMouseEvent,
        });
    }
});

test('PTA preflight rejects a missing problem before an attempt is reserved', async () => {
    const missing = parseHTML('<main>题目不存在</main>')
        .document as unknown as Document;
    const identity = identifyProblem(
        'https://pintia.cn/problem-sets/100/exam/problems/200',
    )!;
    const request = {
        protocolVersion: 1 as const,
        jobId: 'pta-missing',
        oj: identity.oj,
        problem: identity.problem,
        language: 'cpp' as const,
        sourceCode: 'int main() {}',
        sourceHash: 'h',
        createdAt: new Date(0).toISOString(),
    };
    const failure = await new PtaAdapter().preflight(request, {
        document: missing,
        location: {
            href: 'https://pintia.cn/problem-sets/100/exam/problems/type/7?problemSetProblemId=200',
        } as Location,
    });
    assert.equal(failure?.code, 'problem_unavailable');
    assert.equal(failure?.retryable, false);
});

test('PTA exact submission API reports verdict and resource usage', () => {
    const receipt = {
        jobId: 'pta-live',
        submissionId: '2091286432181645312',
        detailUrl:
            'https://pintia.cn/problem-sets/100/exam/submissions/2091286432181645312',
    };
    assert.equal(
        findPtaSubmissionApiUrl(receipt, [
            {
                name: 'https://pintia.cn/api/exams/998877/submissions/2091286432181645312',
            },
        ]),
        'https://pintia.cn/api/exams/998877/submissions/2091286432181645312',
    );
    const event = parsePtaSubmissionPayload(
        {
            submission: {
                id: '2091286432181645312',
                status: 'ACCEPTED',
                score: 100,
                time: 0.031,
                memory: 12_582_912,
                judgeResponseContents: [
                    {
                        programmingJudgeResponseContent: {
                            testcaseJudgeResults: {
                                case1: { result: 'ACCEPTED' },
                                case2: { result: 'ACCEPTED' },
                            },
                        },
                    },
                ],
            },
            queued: 0,
        },
        receipt,
    );
    assert.equal(event?.state, 'accepted');
    assert.equal(event?.verdict, 'ACCEPTED');
    assert.equal(event?.score, 100);
    assert.equal(event?.testNumber, undefined);
    assert.equal(event?.timeMs, 31);
    assert.equal(event?.memoryBytes, 12_582_912);
    const testcaseResources = parsePtaSubmissionPayload(
        {
            submission: {
                id: '2091286432181645312',
                status: '答案错误',
                judgeResponseContents: [
                    {
                        programmingJudgeResponseContent: {
                            testcaseJudgeResults: {
                                case1: { time: 0.012, memory: 1024 },
                                case2: { time: 0.027, memory: 4096 },
                            },
                        },
                    },
                ],
            },
        },
        receipt,
    );
    assert.equal(testcaseResources?.state, 'rejected');
    assert.equal(testcaseResources?.timeMs, 27);
    assert.equal(testcaseResources?.memoryBytes, 4096);
    assert.equal(
        parsePtaSubmissionPayload(
            {
                submission: {
                    id: Number(receipt.submissionId),
                    status: '答案正确',
                    time: 0.001,
                    memory: 2048,
                },
            },
            receipt,
        )?.state,
        'accepted',
    );
    assert.equal(
        parsePtaSubmissionPayload(
            { submission: { id: 'different', status: 'ACCEPTED' } },
            receipt,
        ),
        null,
    );
});

test('PTA polling replaces a captured pending payload without a page refresh', async () => {
    const submissionId = '2091286432181645312';
    const requested: string[] = [];
    const previousWindow = globalThis.window;
    const previousLocation = globalThis.location;
    const previousPerformance = globalThis.performance;
    const previousFetch = globalThis.fetch;
    Object.assign(globalThis, {
        window: {
            __cphPtaResultCapture: {
                submissions: {
                    [submissionId]: {
                        submission: { id: submissionId, status: 'PENDING' },
                    },
                },
            },
        },
        location: {
            origin: 'https://pintia.cn',
            href: `https://pintia.cn/problem-sets/100/exam/submissions/${submissionId}`,
            pathname: `/problem-sets/100/exam/submissions/${submissionId}`,
        },
        performance: {
            getEntriesByType: () => [
                {
                    name: `https://pintia.cn/api/exams/998877/submissions/${submissionId}`,
                },
            ],
        },
        fetch: async (input: string | URL | Request) => {
            requested.push(String(input));
            return Response.json({
                submission: {
                    id: submissionId,
                    status: 'ACCEPTED',
                    time: 0.031,
                    memory: 4096,
                },
            });
        },
    });
    try {
        const result = await readFreshPtaSubmissionResult(submissionId);
        assert.equal(result.ok, true);
        assert.equal(
            parsePtaSubmissionPayload(result.payload, {
                jobId: 'pta-live',
                submissionId,
                detailUrl: `https://pintia.cn/problem-sets/100/exam/submissions/${submissionId}`,
            })?.state,
            'accepted',
        );
        assert.equal(
            requested.some((url) => url.includes('_cph=')),
            true,
        );
    } finally {
        Object.assign(globalThis, {
            window: previousWindow,
            location: previousLocation,
            performance: previousPerformance,
            fetch: previousFetch,
        });
    }
});

test('language selection never guesses unrelated ids', () => {
    assert.equal(
        selectLanguageOption('python', [{ value: '54', label: 'GNU G++17' }]),
        undefined,
    );
});

test('Codeforces realtime events are filtered and decoded', () => {
    const receipt = {
        jobId: 'job',
        submissionId: '99',
        detailUrl: 'https://codeforces.com/contest/1/submission/99',
    };
    const event = parseCodeforcesRealtimeEvent(
        JSON.stringify({
            text: JSON.stringify({
                t: 's',
                d: [
                    null,
                    99,
                    null,
                    null,
                    'TESTS',
                    null,
                    'TESTING',
                    2,
                    2,
                    31,
                    4096,
                ],
            }),
        }),
        receipt,
    );
    assert.equal(event?.state, 'judging');
    assert.equal(event?.testNumber, 3);
    assert.equal(event?.timeMs, 31);
    assert.equal(event?.memoryBytes, 4096);
    assert.equal(
        parseCodeforcesRealtimeEvent(
            JSON.stringify({
                text: JSON.stringify({ t: 's', d: [null, 100] }),
            }),
            receipt,
        ),
        null,
    );
});

test('Codeforces pretests passed is AC through realtime, HTML and API results', () => {
    const receipt = {
        jobId: 'pretests',
        submissionId: '99',
        detailUrl: 'https://codeforces.com/contest/1/submission/99',
    };
    for (const verdict of ['Pretests passed', 'Pretest passed', 'PRETESTS_PASSED']) {
        const realtime = parseCodeforcesRealtimeEvent(JSON.stringify({
            t: 's', d: [null, 99, null, null, 'PRETESTS', null, verdict, 0, 3, 31, 4096],
        }), receipt);
        const { document } = parseHTML(`<table><tr data-submission-id="99">
            <td>99</td><td>when</td><td>who</td><td>A</td><td>GNU C++23</td>
            <td class="verdict-accepted">${verdict}</td>
            <td class="time-consumed-cell">31 ms</td>
            <td class="memory-consumed-cell">4 KB</td>
        </tr></table>`);
        const html = parseCodeforcesStatusDocument(document as unknown as Document, receipt);
        const api = codeforcesApiEventFromPayload({status: 'OK', result: [{
            id: 99, verdict, passedTestCount: 3, timeConsumedMillis: 31, memoryConsumedBytes: 4096,
        }]}, receipt);
        for (const event of [realtime, html, api]) {
            assert.ok(event, verdict);
            assert.equal(event.state, 'accepted', verdict);
            assert.equal(submissionStatusCode(event), 'AC', verdict);
            assert.equal(event.timeMs, 31);
            assert.equal(event.memoryBytes, 4096);
        }
        assert.equal(api?.testNumber, 3);
    }
});

test('Codeforces realtime numeric strings and terminal detail enrichment are preserved', () => {
    const receipt = {
        jobId: 'job',
        submissionId: '99',
        detailUrl: 'https://codeforces.com/gym/1/submission/99',
    };
    const terminal = parseCodeforcesRealtimeEvent(
        JSON.stringify({
            text: JSON.stringify({
                t: 's',
                d: [null, 99, null, null, 'TESTS', null, 'OK', 0, '12'],
            }),
        }),
        receipt,
    )!;
    assert.equal(terminal.state, 'accepted');
    assert.equal(terminal.testNumber, 12);
    assert.equal(hasCodeforcesResourceUsage(terminal), false);

    const enriched = mergeCodeforcesTerminalEvent(terminal, {
        ...terminal,
        verdict: 'Accepted',
        timeMs: 31,
        memoryBytes: 4096,
    });
    assert.equal(enriched.state, 'accepted');
    assert.equal(enriched.verdict, 'OK');
    assert.equal(enriched.testNumber, 12);
    assert.equal(enriched.timeMs, 31);
    assert.equal(enriched.memoryBytes, 4096);
    assert.equal(hasCodeforcesResourceUsage(enriched), true);
});

test('Codeforces Gym terminal resources use the exact status row or API submission', () => {
    const receipt = {
        jobId: 'gym-job',
        submissionId: '388045453',
        detailUrl: 'https://codeforces.com/gym/705739/submission/388045453',
    };
    assert.equal(
        codeforcesStatusUrlFromReceipt(receipt),
        'https://codeforces.com/gym/705739/status',
    );
    const event = codeforcesApiEventFromPayload(
        {
            status: 'OK',
            result: [
                {
                    id: 388045452,
                    verdict: 'WRONG_ANSWER',
                    timeConsumedMillis: 999,
                    memoryConsumedBytes: 999,
                },
                {
                    id: 388045453,
                    verdict: 'OK',
                    passedTestCount: 37,
                    timeConsumedMillis: 46,
                    memoryConsumedBytes: 102400,
                },
            ],
        },
        receipt,
    );
    assert.equal(event?.state, 'accepted');
    assert.equal(event?.testNumber, 37);
    assert.equal(event?.timeMs, 46);
    assert.equal(event?.memoryBytes, 102400);
});

test('Codeforces API reports the current failed test instead of passed-test count', () => {
    const event = codeforcesApiEventFromPayload(
        {
            status: 'OK',
            result: [
                {
                    id: 99,
                    verdict: 'WRONG_ANSWER',
                    passedTestCount: 0,
                },
            ],
        },
        {
            jobId: 'failed-test',
            submissionId: '99',
            detailUrl: 'https://codeforces.com/contest/1/submission/99',
        },
    );
    assert.equal(event?.testNumber, 1);
});

test('Codeforces receipt is accepted only from the matching detail URL', () => {
    const request = {
        protocolVersion: 1 as const,
        jobId: 'safe-receipt',
        oj: 'codeforces' as const,
        problem: {
            url: 'https://codeforces.com/contest/123/problem/A',
            id: '123A',
            contestId: '123',
            index: 'A',
        },
        language: 'cpp' as const,
        sourceCode: 'int main(){}',
        sourceHash: 'h',
        createdAt: new Date().toISOString(),
    };
    const unrelated = parseHTML(
        '<tr data-submission-id="999"><td>another submission</td></tr>',
    ).document as unknown as Document;
    assert.equal(
        findCodeforcesReceipt(request, unrelated, {
            pathname: '/contest/123/status',
        } as Location),
        null,
    );
    assert.equal(
        findCodeforcesReceipt(request, unrelated, {
            pathname: '/contest/124/submission/999',
        } as Location),
        null,
    );
    assert.equal(
        findCodeforcesReceipt(request, unrelated, {
            pathname: '/contest/123/submission/999',
        } as Location)?.submissionId,
        '999',
    );
});

test('Codeforces status rows are filtered by problem, language, and time', () => {
    const { document } = parseHTML(`
        <html><body><table><tbody>
          <tr data-submission-id="101">
            <td><a href="/contest/123/submission/101">101</a></td>
            <td><span class="format-time" data-time="1700000000"></span></td>
            <td>me</td>
            <td><a href="/contest/123/problem/A">123A</a></td>
            <td class="program-type">GNU C++23</td>
            <td class="verdict-accepted">Accepted</td><td>31 ms</td><td>4 KB</td>
          </tr>
          <tr data-submission-id="102">
            <td><a href="/contest/123/submission/102">102</a></td><td></td><td>me</td>
            <td><a href="/contest/123/problem/B">123B</a></td>
            <td class="program-type">PyPy 3</td><td>Accepted</td><td></td><td></td>
          </tr>
        </tbody></table></body></html>`);
    const candidates = collectCodeforcesCandidates(
        document as unknown as Document,
    );
    assert.equal(candidates.length, 2);
    const request = {
        protocolVersion: 1 as const,
        jobId: 'recover',
        oj: 'codeforces' as const,
        problem: {
            url: 'https://codeforces.com/contest/123/problem/A',
            id: '123A',
            contestId: '123',
            index: 'A',
        },
        language: 'cpp' as const,
        sourceCode: 'x',
        sourceHash: 'h',
        createdAt: new Date(1700000000000).toISOString(),
    };
    assert.equal(
        candidateMatchesRequest(candidates[0], request, 1700000000000),
        true,
    );
    assert.equal(
        candidateMatchesRequest(candidates[1], request, 1700000000000),
        false,
    );
    assert.equal(
        candidateMatchesRequest(candidates[0], request, 1700001000000),
        false,
    );
});

test('Codeforces detail status extracts verdict resources from its exact row', () => {
    const { document } = parseHTML(`
      <html><body><table><tbody><tr data-submission-id="99"><td>99</td><td>when</td><td>who</td>
      <td>problem</td><td>GNU C++23</td><td class="verdict-failed">Wrong answer on test 7</td>
      <td class="time-consumed-cell">46 ms</td><td class="memory-consumed-cell">100 KB</td></tr></tbody></table></body></html>`);
    const receipt = {
        jobId: 'job',
        submissionId: '99',
        detailUrl: 'https://codeforces.com/contest/1/submission/99',
    };
    const event = parseCodeforcesStatusDocument(
        document as unknown as Document,
        receipt,
    );
    assert.equal(event?.state, 'rejected');
    assert.equal(event?.testNumber, 7);
    assert.equal(event?.timeMs, 46);
    assert.equal(event?.memoryBytes, 100 * 1024);
});

test('Codeforces active polling bypasses stale pages and prefers a terminal API result', () => {
    const receipt = {
        jobId: 'job',
        submissionId: '99',
        detailUrl: 'https://codeforces.com/contest/1/submission/99',
    };
    assert.equal(
        freshCodeforcesStatusUrl(codeforcesStatusUrlFromReceipt(receipt), 123),
        'https://codeforces.com/contest/1/status?_cph=123',
    );
    const judging = {
        protocolVersion: 1 as const,
        jobId: receipt.jobId,
        state: 'judging' as const,
        submissionId: receipt.submissionId,
        verdict: 'TESTING',
        testNumber: 2,
        detailUrl: receipt.detailUrl,
    };
    const accepted = {
        ...judging,
        state: 'accepted' as const,
        verdict: 'OK',
        testNumber: 10,
        timeMs: 31,
        memoryBytes: 4096,
    };
    assert.equal(preferCodeforcesObservedEvent(judging, accepted), accepted);
});

test('Codeforces observe reaches the API terminal result without a page refresh', async () => {
    const { document } = parseHTML(`
      <html><body>
        <a href="/profile/tester">tester</a>
      </body></html>`);
    const receipt = {
        jobId: 'job',
        submissionId: '99',
        detailUrl: 'https://codeforces.com/contest/1/submission/99',
    };
    const statusHtml = `<html><body><table><tbody>
      <tr data-submission-id="99"><td>99</td><td>when</td><td>tester</td>
      <td>A</td><td>GNU C++23</td><td>Testing on test 2</td>
      <td>0 ms</td><td>0 KB</td></tr>
    </tbody></table></body></html>`;
    const requests: string[] = [];
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            requests.push(url);
            if (url.includes('/api/user.status')) {
                return Response.json({
                    status: 'OK',
                    result: [
                        {
                            id: 99,
                            verdict: 'OK',
                            passedTestCount: 10,
                            timeConsumedMillis: 31,
                            memoryConsumedBytes: 4096,
                        },
                    ],
                });
            }
            return new Response(statusHtml, { status: 200 });
        },
    });
    try {
        const events = [];
        for await (const event of new CodeforcesAdapter().observe(receipt, {
            document: document as unknown as Document,
            location: {
                href: receipt.detailUrl,
            } as Location,
        })) {
            events.push(event);
        }
        assert.equal(events.at(-1)?.state, 'accepted');
        assert.equal(events.at(-1)?.timeMs, 31);
        assert.equal(
            requests.some(
                (url) =>
                    url.includes('/api/user.status') && url.includes('_cph='),
            ),
            true,
        );
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

test('Codeforces status parser never falls back to an unrelated status row', () => {
    const { document } = parseHTML(`
      <html><body><table><tbody><tr data-submission-id="100"><td>100</td><td>when</td><td>who</td>
      <td>problem</td><td>GNU C++23</td><td>Accepted</td><td>31 ms</td><td>4 KB</td>
      </tr></tbody></table></body></html>`);
    assert.equal(
        parseCodeforcesStatusDocument(document as unknown as Document, {
            jobId: 'job',
            submissionId: '99',
            detailUrl: 'https://codeforces.com/contest/1/submission/99',
        }),
        null,
    );
});

test('Codeforces source hash comparison canonicalizes browser newlines', () => {
    assert.equal(canonicalizeSource('a\r\nb\rc\n'), 'a\nb\nc\n');
});

test('Codeforces submit fixture honors compiler preference and fills problem source', async () => {
    const { document, window } = parseHTML(fixture('codeforces-submit.html'));
    const previousEvent = globalThis.Event;
    Object.assign(globalThis, { Event: window.Event });
    try {
        let clicked = false;
        let submitted = false;
        const form = document.querySelector('form') as HTMLFormElement;
        Object.assign(form, {
            submit: () => {
                submitted = true;
            },
        });
        document
            .querySelector('button[type="submit"]')
            ?.addEventListener('click', (event) => {
                clicked = true;
                event.preventDefault();
            });

        test('Codeforces dispatches through the native form submission path', () => {
            let submitted = false;
            let requestSubmitted = false;
            let clicked = false;
            const form = {
                ownerDocument: {
                    defaultView: {},
                    createElement: () => ({
                        type: '',
                        name: '',
                        value: '',
                    }),
                },
                appendChild() {},
                submit() {
                    submitted = true;
                },
                requestSubmit() {
                    requestSubmitted = true;
                },
            } as unknown as HTMLFormElement;
            const button = {
                getAttribute: () => null,
                click: () => {
                    clicked = true;
                },
            } as unknown as HTMLElement;
            assert.equal(submitCodeforcesForm(form, button), 'nativeSubmit');
            assert.equal(submitted, true);
            assert.equal(clicked, false);
            assert.equal(requestSubmitted, false);
        });
        const adapter = new CodeforcesAdapter();
        await adapter.submit(
            {
                ...codeforcesRequest('int main() {}'),
                languagePreferences: { cpp: 'clang' },
            },
            {
                document: document as unknown as Document,
                location: {
                    href: 'https://codeforces.com/problemset/submit',
                } as Location,
            },
        );
        assert.equal(
            document.querySelector<HTMLSelectElement>(
                'select[name="programTypeId"]',
            )?.value,
            '5',
        );
        assert.equal(
            document.querySelector<HTMLInputElement>(
                'input[name="submittedProblemCode"]',
            )?.value,
            '123A',
        );
        assert.equal(
            document.querySelector<HTMLTextAreaElement>(
                'textarea[name="source"]',
            )?.value,
            'int main() {}',
        );
        assert.equal(submitted, true);
        assert.equal(clicked, false);
    } finally {
        Object.assign(globalThis, { Event: previousEvent });
    }
});

test('Codeforces does not dispatch a prepared form after final authorization fails', async () => {
    const { document, window } = parseHTML(fixture('codeforces-submit.html'));
    const previousEvent = globalThis.Event;
    Object.assign(globalThis, { Event: window.Event });
    let submitted = false;
    const form = document.querySelector('form') as HTMLFormElement;
    Object.assign(form, {
        submit: () => {
            submitted = true;
        },
    });
    try {
        await assert.rejects(
            new CodeforcesAdapter().submit(codeforcesRequest('int main() {}'), {
                document: document as unknown as Document,
                location: {
                    href: 'https://codeforces.com/problemset/submit',
                    origin: 'https://codeforces.com',
                    pathname: '/problemset/submit',
                } as Location,
                assertCanCommit: async () => {
                    throw new Error('submission_window_expired');
                },
            }),
            /submission_window_expired/,
        );
        assert.equal(submitted, false);
    } finally {
        Object.assign(globalThis, { Event: previousEvent });
    }
});

test('Codeforces lost response recovers exactly one source-matching submission', async () => {
    const statusHtml = fixture('codeforces-status.html');
    const detailHtml = fixture('codeforces-detail.html');
    const detailDocument = parseHTML(detailHtml).document;
    const detailSource = detailDocument.querySelector(
        '#program-source-text',
    )?.textContent;
    assert.ok(detailSource?.includes('int main()'));
    const request = codeforcesRequest(
        (detailSource ?? '').replace(/\n/g, '\r\n'),
    );
    assert.equal(
        await hashCanonicalSource(detailSource ?? ''),
        request.sourceHash,
    );
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            return new Response(
                url.includes('/submission/7001') ? detailHtml : statusHtml,
                { status: 200 },
            );
        },
    });
    try {
        const receipt = await recoverCodeforcesReceipt(
            request,
            parseHTML('<html></html>').document as unknown as Document,
            new Date(1700000000000).toISOString(),
            { attempts: 1, intervalMs: 0 },
        );
        assert.equal(receipt?.submissionId, '7001');
        assert.equal(
            receipt?.detailUrl,
            'https://codeforces.com/contest/123/submission/7001',
        );
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

test('Codeforces parses the localized status-page timestamp', () => {
    const element = {
        dataset: {},
        getAttribute: () => null,
        textContent: 'Aug/30/2026 18:42:39',
    } as unknown as HTMLElement;
    assert.equal(
        parseCodeforcesTime(element),
        new Date('Aug 30, 2026 18:42:39').getTime(),
    );
});

test('Codeforces status landing recovers the unique fresh API submission without source page access', async () => {
    const attemptedAt = 1700000002000;
    const request = codeforcesRequest('int main() { return 0; }');
    const statusDocument = parseHTML(
        '<html><body><header id="header"><a href="https://codeforces.com/profile/fixture_user">fixture_user</a></header></body></html>',
    ).document as unknown as Document;
    const diagnostics: string[] = [];
    const previousFetch = globalThis.fetch;
    Object.assign(globalThis, {
        fetch: async () =>
            new Response(
                JSON.stringify({
                    status: 'OK',
                    result: [
                        {
                            id: 7001,
                            contestId: 123,
                            creationTimeSeconds: 1700000000,
                            problem: { contestId: 123, index: 'A' },
                            programmingLanguage: 'C++23 (GCC 14-64, msys2)',
                        },
                    ],
                }),
                {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                },
            ),
    });
    try {
        const receipt = await recoverCodeforcesReceipt(
            request,
            statusDocument,
            new Date(attemptedAt).toISOString(),
            {
                attempts: 1,
                intervalMs: 0,
                currentUrl: 'https://codeforces.com/contest/123/my',
                diagnostic: (stage, detail) =>
                    diagnostics.push(`${stage}:${detail ?? ''}`),
            },
        );
        assert.equal(receipt?.submissionId, '7001');
        assert.ok(
            diagnostics.some((entry) =>
                entry.includes(
                    'codeforces_api_query:mode=user.status;account=fixture_user',
                ),
            ),
        );
        assert.ok(
            diagnostics.some((entry) =>
                entry.includes(
                    'codeforces_status_landing:directCandidates=7001:',
                ),
            ),
        );
    } finally {
        Object.assign(globalThis, { fetch: previousFetch });
    }
});

test('Codeforces submit landing recovers the unique fresh API submission without source page access', async () => {
    const attemptedAt = 1700000002000;
    const request = codeforcesRequest('int main() { return 0; }');
    const submitDocument = parseHTML(
        '<html><body><header id="header"><a href="/profile/fixture_user">fixture_user</a></header></body></html>',
    ).document as unknown as Document;
    const diagnostics: string[] = [];
    const previousFetch = globalThis.fetch;
    Object.assign(globalThis, {
        fetch: async () =>
            new Response(
                JSON.stringify({
                    status: 'OK',
                    result: [
                        {
                            id: 7001,
                            contestId: 123,
                            creationTimeSeconds: 1700000000,
                            problem: { contestId: 123, index: 'A' },
                            programmingLanguage: 'C++23 (GCC 14-64, msys2)',
                        },
                    ],
                }),
                {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                },
            ),
    });
    try {
        const receipt = await recoverCodeforcesReceipt(
            request,
            submitDocument,
            new Date(attemptedAt).toISOString(),
            {
                attempts: 1,
                intervalMs: 0,
                currentUrl: 'https://codeforces.com/contest/123/submit',
                diagnostic: (stage, detail) =>
                    diagnostics.push(`${stage}:${detail ?? ''}`),
            },
        );
        assert.equal(receipt?.submissionId, '7001');
        assert.ok(
            diagnostics.some((entry) =>
                entry.includes(
                    'codeforces_api_direct_recovery:candidates=7001:',
                ),
            ),
        );
    } finally {
        Object.assign(globalThis, { fetch: previousFetch });
    }
});

test('Codeforces recovery does not claim an earlier serial submission', async () => {
    const attemptedAt = 1700000020000;
    const request = codeforcesRequest('int main() { while (true) {} }');
    const statusDocument = parseHTML(
        '<html><body><header id="header"><a href="/profile/fixture_user">fixture_user</a></header></body></html>',
    ).document as unknown as Document;
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    Object.assign(globalThis, {
        DOMParser,
        fetch: async () =>
            new Response(
                JSON.stringify({
                    status: 'OK',
                    result: [
                        {
                            id: 7001,
                            contestId: 123,
                            creationTimeSeconds: 1700000000,
                            problem: { contestId: 123, index: 'A' },
                            programmingLanguage: 'C++23 (GCC 14-64, msys2)',
                        },
                    ],
                }),
                {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                },
            ),
    });
    try {
        const receipt = await recoverCodeforcesReceipt(
            request,
            statusDocument,
            new Date(attemptedAt).toISOString(),
            {
                attempts: 1,
                intervalMs: 0,
                currentUrl: 'https://codeforces.com/problemset/status',
            },
        );
        assert.equal(receipt, null);
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

test('Codeforces lost response recovery waits for a delayed status row', async () => {
    const statusHtml = fixture('codeforces-status.html');
    const detailHtml = fixture('codeforces-detail.html');
    const detailSource = parseHTML(detailHtml).document.querySelector(
        '#program-source-text',
    )?.textContent;
    const request = codeforcesRequest(detailSource ?? '');
    const previousFetch = globalThis.fetch;
    const previousParser = globalThis.DOMParser;
    let statusFetches = 0;
    Object.assign(globalThis, {
        DOMParser,
        fetch: async (input: string | URL | Request) => {
            const url = String(input);
            if (url.includes('/submission/7001')) {
                return new Response(detailHtml, { status: 200 });
            }
            statusFetches += 1;
            return new Response(
                statusFetches === 1 ? '<html></html>' : statusHtml,
                { status: 200 },
            );
        },
    });
    try {
        const receipt = await recoverCodeforcesReceipt(
            request,
            parseHTML('<html></html>').document as unknown as Document,
            new Date(1700000000000).toISOString(),
            { attempts: 2, intervalMs: 0 },
        );
        assert.equal(statusFetches, 2);
        assert.equal(receipt?.submissionId, '7001');
    } finally {
        Object.assign(globalThis, {
            fetch: previousFetch,
            DOMParser: previousParser,
        });
    }
});

const fixture = (name: string): string =>
    readFileSync(resolve(process.cwd(), 'src/tests/fixtures', name), 'utf8');

const codeforcesRequest = (sourceCode: string) => ({
    protocolVersion: 1 as const,
    jobId: 'fixture-job',
    oj: 'codeforces' as const,
    problem: {
        url: 'https://codeforces.com/problemset/problem/123/A',
        id: '123A',
        contestId: '123',
        index: 'A',
    },
    language: 'cpp' as const,
    sourceCode,
    sourceHash: createHash('sha256')
        .update(canonicalizeSource(sourceCode))
        .digest('hex'),
    createdAt: new Date(1700000000000).toISOString(),
});

test('language cache expires after 24 hours and refreshes on page changes', () => {
    const first = updateLanguageCache(
        undefined,
        [{ value: '1', label: 'GNU C++17' }],
        0,
    );
    assert.equal(updateLanguageCache(first, first.options, 1), first);
    const changed = updateLanguageCache(
        first,
        [{ value: '2', label: 'GNU C++23' }],
        1,
    );
    assert.notEqual(changed, first);
    const expired = updateLanguageCache(
        first,
        first.options,
        24 * 60 * 60 * 1000 + 1,
    );
    assert.notEqual(expired, first);
});

test('Nowcoder URLs stay on the integrated contest editor', () => {
    const adapter = new NowcoderAdapter();
    const value = identifyProblem(
        'https://ac.nowcoder.com/acm/contest/127094/B',
    )!;
    assert.equal(
        adapter.resolveSubmitUrl({
            protocolVersion: 1,
            jobId: 'nowcoder',
            oj: value.oj,
            problem: value.problem,
            language: 'cpp',
            sourceCode: 'x',
            sourceHash: 'h',
            createdAt: new Date(0).toISOString(),
        }),
        value.problem.url,
    );
});

test('Nowcoder legacy ACM editor uses its rendered language and main-world bridge', async () => {
    const { document } = parseHTML(`<html><body><div id="jsCodeEditor">
      <div class="subject-eidt-header"><div class="btn-group">
        <button class="dropdown-toggle"><span class="dropdown-value">C++20</span></button>
        <ul class="dropdown-menu"><li>Java 17</li><li>C++20 (GCC 11)</li><li>Python 3</li></ul>
      </div></div><button class="btn-submit">保存并提交</button></div></body></html>`);
    const previousChrome = globalThis.chrome;
    const messages: unknown[] = [];
    Object.assign(globalThis, {
        chrome: {
            runtime: {
                sendMessage: async (message: unknown) => {
                    messages.push(message);
                    return {
                        ok: true,
                        status: 200,
                        submissionId: '987654321',
                        detailUrl:
                            'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=987654321',
                    };
                },
            },
        },
    });
    try {
        const identity = identifyProblem(
            'https://ac.nowcoder.com/acm/contest/139659/A',
        )!;
        const request = {
            protocolVersion: 1 as const,
            jobId: 'nowcoder-acm',
            oj: identity.oj,
            problem: identity.problem,
            language: 'cpp' as const,
            sourceCode: 'int main() {}',
            sourceHash: 'hash',
            createdAt: new Date().toISOString(),
        };
        const receipt = await new NowcoderAdapter().submit(request, {
            document: document as unknown as Document,
            location: { href: request.problem.url } as Location,
        });
        assert.deepEqual(messages, [
            {
                type: 'cph-nowcoder-submit-main-world',
                jobId: request.jobId,
                languageLabel: 'C++20 (GCC 11)',
            },
        ]);
        assert.equal(receipt?.submissionId, '987654321');
    } finally {
        Object.assign(globalThis, { chrome: previousChrome });
    }
});

test('Nowcoder receipt fallback reads the exact terminal submission id', () => {
    const { document } = parseHTML(
        '<html><body><div class="panel-body">答案正确（本次提交 id: 987654321）</div></body></html>',
    );
    const identity = identifyProblem(
        'https://ac.nowcoder.com/acm/contest/139659/A',
    )!;
    const receipt = findNowcoderReceipt(
        {
            protocolVersion: 1,
            jobId: 'nowcoder-receipt',
            oj: identity.oj,
            problem: identity.problem,
            language: 'cpp',
            sourceCode: '',
            sourceHash: '',
            createdAt: new Date().toISOString(),
        },
        document as unknown as Document,
        {
            origin: 'https://ac.nowcoder.com',
            href: identity.problem.url,
        } as Location,
    );
    assert.equal(receipt?.submissionId, '987654321');
    assert.equal(
        receipt?.detailUrl,
        'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=987654321',
    );
});

test('Nowcoder ambiguous bridge response enters receipt recovery without resubmitting', async () => {
    const { document } = parseHTML(`<html><body><div id="jsCodeEditor">
      <div class="subject-eidt-header"><div class="btn-group"><ul class="dropdown-menu"><li>C++20</li></ul></div></div>
      <button class="btn-submit">保存并提交</button></div></body></html>`);
    const previousChrome = globalThis.chrome;
    Object.assign(globalThis, {
        chrome: {
            runtime: {
                sendMessage: async () => ({
                    ok: false,
                    status: 0,
                    error: '牛客没有返回精确评测记录编号。',
                    diagnostic:
                        'path=/acm/contest/139659/A;editor=codemirror;languages=1[C++20];submit=button.btn-submit:保存并提交;stage=clicked-waiting-receipt',
                }),
            },
        },
    });
    try {
        const identity = identifyProblem(
            'https://ac.nowcoder.com/acm/contest/139659/A',
        )!;
        assert.equal(
            await new NowcoderAdapter().submit(
                {
                    protocolVersion: 1,
                    jobId: 'nowcoder-diagnostic',
                    oj: identity.oj,
                    problem: identity.problem,
                    language: 'cpp',
                    sourceCode: 'secret-source-must-not-appear',
                    sourceHash: 'secret-hash-must-not-appear',
                    createdAt: new Date().toISOString(),
                },
                {
                    document: document as unknown as Document,
                    location: { href: identity.problem.url } as Location,
                },
            ),
            null,
        );
    } finally {
        Object.assign(globalThis, { chrome: previousChrome });
    }
});

test('Nowcoder verdict text maps to submission states', () => {
    assert.equal(parseNowcoderStatus('正在判题 测试点 #3').state, 'judging');
    assert.equal(parseNowcoderStatus('正在判题 测试点 #3').testNumber, 3);
    assert.equal(
        parseNowcoderStatus('Accepted 31 ms 4096 KB').state,
        'accepted',
    );
    assert.equal(parseNowcoderStatus('答案错误 测试点 5').state, 'rejected');
    assert.equal(parseNowcoderStatus('答案错误 测试点 5').testNumber, 5);
    assert.equal(parseNowcoderStatus('答案正确').state, 'accepted');
    assert.equal(parseNowcoderStatus('段错误：数组越界').verdict, '段错误');
    assert.equal(parseNowcoderStatus('超时').verdict, '超时');
});

test('Nowcoder ACM status payload preserves official time and memory units', () => {
    const event = parseNowcoderStatusPayload(
        {
            code: 0,
            data: {
                status: 5,
                judgeReplyDesc: '答案正确',
                timeConsumption: 31,
                memoryConsumption: 4096,
            },
        },
        {
            jobId: 'nowcoder-result',
            submissionId: '987654321',
            detailUrl:
                'https://ac.nowcoder.com/acm/contest/view-submission?submissionId=987654321',
        },
    );
    assert.equal(event.state, 'accepted');
    assert.equal(event.timeMs, 31);
    assert.equal(event.memoryBytes, 4096 * 1024);
});

test('Nowcoder practice capture maps verdict and resources', () => {
    assert.deepEqual(parseNowcoderPracticeResult({ status: 1 }), {
        state: 'judging',
        verdict: '正在评测',
        score: undefined,
        testNumber: undefined,
        testTotal: undefined,
        timeMs: undefined,
        memoryBytes: undefined,
    });
    assert.deepEqual(
        parseNowcoderPracticeResult({
            status: 3,
            judgeReplyDesc: '答案正确',
            timeConsumption: 31,
            memoryConsumption: 4096,
            rightCaseNum: 12,
            allCaseNum: 12,
            rightHundredRate: 100,
        }),
        {
            state: 'accepted',
            verdict: '答案正确',
            score: 100,
            testNumber: 12,
            testTotal: 12,
            timeMs: 31,
            memoryBytes: 4 * 1024 * 1024,
        },
    );
});

test('domestic OJ proxy failures produce a recoverable direct-connect hint', () => {
    const issue = classifyDomesticOjNavigationError(
        'nowcoder',
        'net::ERR_TUNNEL_CONNECTION_FAILED',
    );
    assert.equal(issue?.code, 'domestic_oj_proxy_error');
    assert.match(issue?.message ?? '', /直连/);
    assert.match(
        classifyDomesticOjNavigationError(
            'hdu',
            'net::ERR_PROXY_CONNECTION_FAILED',
        )?.message ?? '',
        /acm\.hdu\.edu\.cn/,
    );
    assert.equal(
        classifyDomesticOjNavigationError(
            'codeforces',
            'net::ERR_TUNNEL_CONNECTION_FAILED',
        ),
        null,
    );
});

test('reloaded submission tabs cannot emit regressive or duplicate events', () => {
    const previous = {
        protocolVersion: 1 as const,
        jobId: 'job',
        sequence: 4,
        state: 'judging' as const,
        submissionId: '99',
        verdict: 'Running on test 3',
        testNumber: 3,
        timestamp: new Date().toISOString(),
    };
    assert.equal(
        shouldSkipSubmissionEvent(previous, 'submitted', {
            submissionId: '99',
        }),
        true,
    );
    assert.equal(
        shouldSkipSubmissionEvent(previous, 'judging', {
            submissionId: '99',
            verdict: 'Running on test 3',
            testNumber: 3,
        }),
        true,
    );
    assert.equal(
        shouldSkipSubmissionEvent(previous, 'judging', {
            submissionId: '99',
            verdict: 'Running on test 4',
            testNumber: 4,
        }),
        false,
    );
    assert.equal(
        shouldSkipSubmissionEvent(
            { ...previous, state: 'accepted', verdict: 'AC' },
            'submitted',
            { submissionId: '99' },
        ),
        true,
    );
});

test('terminal submission events preserve the latest judging test progress', () => {
    const previous = {
        protocolVersion: 1 as const,
        jobId: 'job',
        sequence: 4,
        state: 'judging' as const,
        submissionId: '99',
        verdict: 'Judging Test #95',
        testNumber: 95,
        timestamp: new Date().toISOString(),
    };
    assert.deepEqual(
        preserveSubmissionProgress(previous, {
            submissionId: '99',
            verdict: '100',
            score: 100,
        }),
        {
            submissionId: '99',
            verdict: '100',
            score: 100,
            testNumber: 95,
            testTotal: undefined,
        },
    );
});

test('only an explicit user action may bring a submission tab forward', () => {
    assert.equal(
        shouldActivateSubmissionTab(
            'needs_user_action',
            'user_action_required',
        ),
        true,
    );
    assert.equal(
        shouldActivateSubmissionTab(
            'needs_user_action',
            'ambiguous_submit_result',
        ),
        false,
    );
    assert.equal(
        shouldActivateSubmissionTab('failed', 'adapter_outdated'),
        false,
    );
    assert.equal(
        shouldActivateSubmissionTab('failed', 'navigation_failed'),
        false,
    );
});

test('browser replay restores a dispatched event erased by older builds', () => {
    const request = {
        protocolVersion: 1 as const,
        jobId: 'resume-job',
        oj: 'qoj' as const,
        problem: { url: 'https://qoj.ac/problem/112', id: '112' },
        language: 'cpp' as const,
        sourceCode: '',
        sourceHash: 'hash',
        createdAt: new Date(1700000000000).toISOString(),
    };
    const submitted = {
        protocolVersion: 1 as const,
        jobId: request.jobId,
        sequence: 2,
        state: 'submitted' as const,
        submissionId: '7001',
        timestamp: new Date(1700000001000).toISOString(),
    };
    assert.deepEqual(
        submissionEventsForReplay(request, [submitted]).map((event) => [
            event.sequence,
            event.state,
        ]),
        [
            [1, 'dispatched'],
            [2, 'submitted'],
        ],
    );
    assert.equal(submissionEventsForReplay(request, [])[0].state, 'dispatched');
});
