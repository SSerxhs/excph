import assert from "assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import test from "node:test";
import { loadManifest, resolveCases } from "../manifest";
import {
  LiveTestUiServer,
  loadRecentCaseResults,
  selectUiCases,
} from "../uiServer";

const manifestPath = path.resolve(
  __dirname,
  "..",
  "..",
  "catalog",
  "all-ojs-smoke.json",
);

test("filters the one-click matrix by OJ and language", () => {
  const manifest = loadManifest(manifestPath);
  const cases = resolveCases(manifest, manifestPath, {});
  for (const target of manifest.matrix?.targets ?? []) {
    assert.equal(
      selectUiCases(cases, { oj: target.id }).length,
      cases.filter((item) => item.target === target.id).length,
    );
  }
  assert.ok(
    selectUiCases(cases, { language: "python" }).every(
      (item) => item.language === "python",
    ),
  );
  assert.equal(
    selectUiCases(cases, {
      oj: "hdu",
      language: "python",
    }).length,
    0,
  );
  assert.deepEqual(
    selectUiCases(cases, {
      caseIds: [cases[2].id, cases[0].id],
    }).map((item) => item.id),
    [cases[0].id, cases[2].id],
  );
});

test("serves the one-click selector and protects its API with a session token", async () => {
  const requiredBrowserVersion = "test-browser-version";
  const ui = new LiveTestUiServer({
    manifestPath,
    port: 0,
    requiredBrowserVersion,
  });
  const port = await ui.start();
  const origin = `http://127.0.0.1:${port}`;
  try {
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /exCPH 一键真实提交测试/);
    assert.match(html, /成功率/);
    assert.match(html, /当前提交/);
    assert.match(html, /等待浏览器人工验证/);
    assert.match(html, /waiting_for_user_action/);
    assert.match(html, /item\.error\?\.message/);
    assert.match(html, /未通过详情/);
    assert.match(html, /<th>最近结果<\/th>/);
    assert.match(
      html,
      /<thead>\s*<tr>\s*<th>选择<\/th>\s*<th>OJ<\/th>\s*<th>语言<\/th>\s*<th>期望<\/th>\s*<th>固定题目<\/th>\s*<th>最近结果<\/th>\s*<\/tr>\s*<\/thead>/,
    );
    assert.match(html, /勾选当前筛选/);
    assert.match(html, /data-case-id/);
    assert.match(html, />打开<\/a>/);
    assert.match(html, /recent-result-box/);
    assert.match(html, /Array\.from\(\s*\{\s*length:\s*5\s*\}/);
    assert.match(
      html,
      /response\.status === 403 && body\.error === "forbidden"/,
    );
    assert.match(html, /window\.location\.reload\(\)/);
    assert.doesNotMatch(
      html,
      /符合预期" : "不符合预期"\} · \$\{esc\(result\.actualCode/,
    );
    assert.match(html, /\(item\.target \|\| item\.oj\) === oj/);
    assert.doesNotMatch(html, /customCases|SUBMIT N|confirmation/);
    const token = html.match(/const token = "([^"]+)"/)?.[1];
    assert.ok(token);

    const unauthorized = await fetch(`${origin}/api/config`);
    assert.equal(unauthorized.status, 403);

    const config = await fetch(`${origin}/api/config`, {
      headers: {
        origin,
        "x-excph-ui-token": token,
      },
    });
    assert.equal(config.status, 200);
    const body = (await config.json()) as {
      uiApiVersion: number;
      requiredBrowserVersion: string;
      ojFilters: string[];
      languageFilters: string[];
      ojs: Array<{ id: string; enabled: boolean }>;
      cases: Array<{
        id: string;
        target: string;
        oj: string;
        scenario: string;
        recentResults: unknown[];
      }>;
    };
    assert.equal(body.uiApiVersion, 5);
    assert.equal(body.requiredBrowserVersion, requiredBrowserVersion);
    assert.equal(body.cases.length, 143);
    assert.equal(new Set(body.cases.map((item) => item.oj)).size, 14);
    assert.equal(new Set(body.cases.map((item) => item.target)).size, 15);
    assert.deepEqual(
      body.ojFilters.filter(
        (item) => item.startsWith("codeforces") || item.startsWith("nowcoder-"),
      ),
      ["codeforces", "nowcoder-acm", "nowcoder-practice"],
    );
    assert.equal(body.languageFilters.length, 10);
    assert.deepEqual(
      body.cases
        .filter((item) => item.target === "hdu")
        .map((item) => item.scenario),
      [
        "accepted",
        "wrong_answer",
        "compilation_error",
        "time_limit",
        "runtime_error",
        "memory_limit",
        "output_limit",
      ],
    );
    assert.ok(body.cases.every((item) => item.recentResults.length <= 5));
    assert.equal(
      new Set(
        body.cases
          .filter((item) => item.oj === "codeforces")
          .map((item) => item.scenario),
      ).size,
      10,
    );
    assert.deepEqual(
      [
        ...new Set(
          body.cases
            .filter((item) => item.oj === "codeforces")
            .map((item) => item.target),
        ),
      ].sort(),
      ["codeforces"],
    );
    assert.deepEqual(
      [
        ...new Set(
          body.cases
            .filter((item) => item.oj === "nowcoder")
            .map((item) => item.target),
        ),
      ].sort(),
      ["nowcoder-acm", "nowcoder-practice"],
    );
    assert.equal(body.ojs.filter((oj) => oj.enabled).length, 14);
    assert.ok(body.ojs.some((oj) => oj.id === "atcoder" && oj.enabled));

    const crossOrigin = await fetch(`${origin}/api/config`, {
      headers: {
        origin: "https://example.com",
        "x-excph-ui-token": token,
      },
    });
    assert.equal(crossOrigin.status, 403);

    const invalidRun = await fetch(`${origin}/api/run`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-excph-ui-token": token,
      },
      body: JSON.stringify({
        oj: "hdu",
        language: "python",
      }),
    });
    assert.equal(invalidRun.status, 400);
    assert.equal(
      ((await invalidRun.json()) as { error: string }).error,
      "invalid_case_selection",
    );
  } finally {
    await ui.stop();
  }
});

test("loads the five most recent persisted results for each case", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "excph-history-"));
  const manifest = loadManifest(manifestPath);
  const cases = resolveCases(manifest, manifestPath, {});
  for (let index = 0; index < 6; index += 1) {
    const timestamp = new Date(Date.UTC(2026, 8, 1, 0, index)).toISOString();
    fs.writeFileSync(
      path.join(directory, `run-${index}.json`),
      JSON.stringify({
        schemaVersion: 1,
        runId: `run-${index}`,
        startedAt: timestamp,
        finishedAt: timestamp,
        manifestPath,
        results: [
          {
            caseId: cases[0].id,
            jobId: `job-${index}`,
            status: index === 5 ? "failed" : "passed",
            expected: ["AC"],
            scenario: cases[0].scenario,
            events: [],
            diagnostics: [],
            sourceHash: "hash",
            startedAt: timestamp,
            finishedAt: timestamp,
          },
        ],
      }),
    );
  }
  fs.mkdirSync(path.join(directory, ".runs"));
  const partialTimestamp = new Date(Date.UTC(2026, 8, 1, 0, 6)).toISOString();
  fs.writeFileSync(
    path.join(directory, ".runs", "run-6.json"),
    JSON.stringify({
      schemaVersion: 1,
      runId: "run-6",
      startedAt: partialTimestamp,
      manifestPath,
      results: [
        {
          caseId: cases[0].id,
          jobId: "job-6",
          status: "passed",
          expected: ["AC"],
          scenario: cases[0].scenario,
          events: [],
          diagnostics: [],
          sourceHash: "hash",
          startedAt: partialTimestamp,
          finishedAt: partialTimestamp,
        },
      ],
    }),
  );
  fs.writeFileSync(path.join(directory, "broken.json"), "{");

  const recent = loadRecentCaseResults(directory, cases);
  assert.equal(recent[cases[0].id].length, 5);
  assert.equal(recent[cases[0].id][0].runId, "run-6");
  assert.equal(recent[cases[0].id][0].status, "passed");
  assert.equal(recent[cases[0].id][1].runId, "run-5");
  assert.equal(recent[cases[0].id][1].status, "failed");
  assert.equal(recent[cases[0].id][4].runId, "run-2");

  const reassigned = cases.find((item) => item.id === "atcoder-time-limit");
  assert.ok(reassigned);
  const identityTimestamp = new Date(Date.UTC(2026, 8, 1, 1, 0)).toISOString();
  const identityResult = {
    caseId: reassigned.id,
    jobId: "identity-job",
    status: "failed",
    expected: reassigned.expected,
    scenario: reassigned.scenario,
    events: [],
    diagnostics: [],
    sourceHash: "identity-hash",
    startedAt: identityTimestamp,
    finishedAt: identityTimestamp,
  };
  fs.writeFileSync(
    path.join(directory, "legacy-language.json"),
    JSON.stringify({
      schemaVersion: 1,
      runId: "legacy-language",
      startedAt: identityTimestamp,
      finishedAt: identityTimestamp,
      manifestPath,
      results: [identityResult],
    }),
  );
  fs.writeFileSync(
    path.join(directory, "wrong-language.json"),
    JSON.stringify({
      schemaVersion: 1,
      runId: "wrong-language",
      startedAt: identityTimestamp,
      finishedAt: identityTimestamp,
      manifestPath,
      results: [
        {
          ...identityResult,
          jobId: "wrong-language-job",
          language: "cpp",
          target: reassigned.target,
          oj: reassigned.oj,
          problem: reassigned.problem,
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(directory, "matching-identity.json"),
    JSON.stringify({
      schemaVersion: 1,
      runId: "matching-identity",
      startedAt: identityTimestamp,
      finishedAt: identityTimestamp,
      manifestPath,
      results: [
        {
          ...identityResult,
          jobId: "matching-identity-job",
          language: reassigned.language,
          target: reassigned.target,
          oj: reassigned.oj,
          problem: reassigned.problem,
        },
      ],
    }),
  );
  const identityHistory = loadRecentCaseResults(directory, cases);
  assert.deepEqual(
    identityHistory[reassigned.id].map((item) => item.runId),
    ["matching-identity"],
  );

  const outputLimit = cases.find((item) => item.id === "qoj-output-limit");
  assert.ok(outputLimit);
  const policyTimestamp = new Date(Date.UTC(2026, 8, 1, 2, 0)).toISOString();
  fs.writeFileSync(
    path.join(directory, "expanded-policy.json"),
    JSON.stringify({
      schemaVersion: 1,
      runId: "expanded-policy",
      startedAt: policyTimestamp,
      finishedAt: policyTimestamp,
      manifestPath,
      results: [
        {
          caseId: outputLimit.id,
          target: outputLimit.target,
          oj: outputLimit.oj,
          problem: outputLimit.problem,
          language: outputLimit.language,
          jobId: "expanded-policy-job",
          status: "failed",
          expected: ["OLE"],
          scenario: outputLimit.scenario,
          actualCode: "UKE",
          reason: "Expected OLE but received UKE (TL).",
          submissionId: "123",
          detailUrl: "https://qoj.ac/submission/123",
          events: [
            {
              protocolVersion: 1,
              jobId: "expanded-policy-job",
              sequence: 1,
              state: "rejected",
              verdict: "TL",
              submissionId: "123",
              detailUrl: "https://qoj.ac/submission/123",
              timestamp: policyTimestamp,
            },
          ],
          diagnostics: [],
          sourceHash: "expanded-policy-hash",
          startedAt: policyTimestamp,
          finishedAt: policyTimestamp,
        },
      ],
    }),
  );
  const policyHistory = loadRecentCaseResults(directory, cases);
  assert.equal(policyHistory[outputLimit.id][0].status, "passed");
  assert.equal(policyHistory[outputLimit.id][0].actualCode, "TLE");
  assert.deepEqual(policyHistory[outputLimit.id][0].expected, [
    "OLE",
    "TLE",
    "RE",
    "WA",
  ]);
  assert.equal(policyHistory[outputLimit.id][0].reason, undefined);
});
