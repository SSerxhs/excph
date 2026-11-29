import assert from "assert/strict";
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import test from "node:test";
import {
  PROTOCOL_VERSION,
  type BrowserDiagnostic,
  type SubmissionEvent,
  type SubmissionRequest,
} from "@cph/protocol";
import { WebSocket } from "ws";
import {
  evaluateCase,
  LiveSubmissionRunner,
  productionEvidenceError,
  prepareLiveSource,
} from "../runner";
import { loadManifest, resolveCases } from "../manifest";
import { LiveProtocolServer } from "../server";
import type { LiveManifest } from "../types";

test("requires the real adapter submission diagnostics", () => {
  const diagnostic: BrowserDiagnostic = {
    browserVersion: "0.0.106",
    timestamp: new Date(0).toISOString(),
    jobs: [
      {
        jobId: "job",
        oj: "codeforces",
        problemId: "4A",
        diagnosticTimeline: [
          {
            timestamp: new Date(0).toISOString(),
            stage: "adapter_matched",
          },
          {
            timestamp: new Date(0).toISOString(),
            stage: "attempt_reserved",
          },
          {
            timestamp: new Date(0).toISOString(),
            stage: "adapter_submit_started",
          },
          {
            timestamp: new Date(0).toISOString(),
            stage: "adapter_submit_returned",
            detail: "submissionId=123",
          },
        ],
      },
    ],
  };
  assert.equal(productionEvidenceError("job", [diagnostic]), undefined);
  assert.match(
    productionEvidenceError("job", [
      {
        ...diagnostic,
        jobs: [
          {
            ...diagnostic.jobs[0],
            diagnosticTimeline: diagnostic.jobs[0].diagnosticTimeline?.filter(
              (entry) => entry.stage !== "adapter_submit_started",
            ),
          },
        ],
      },
    ]) ?? "",
    /adapter_submit_started/,
  );
});

for (const oj of ["codeforces", "hdu"] as const) {
  test(`runs ${oj} cases strictly serially through production protocol messages`, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "excph-live-"));
    const sourceFile = path.join(directory, "answer.cpp");
    fs.writeFileSync(sourceFile, "int main() { return 0; }");
    const cases = ["first", "second"].map((id) => ({
      ...liveCase(id, sourceFile),
      oj,
      problem:
        oj === "hdu"
          ? {
              url: "https://acm.hdu.edu.cn/showproblem.php?pid=1000",
              id: "1000",
            }
          : liveCase(id, sourceFile).problem,
      submissionIntervalMs: 50,
    }));
    const manifest: LiveManifest = {
      schemaVersion: 1,
      defaults: { intervalMs: 0, timeoutMs: 2_000 },
      cases,
    };
    const server = new LiveProtocolServer({ port: 0 });
    await server.start();
    const socket = new WebSocket(
      `ws://127.0.0.1:${server.listeningPort()}/cph-submit/ws?token=test-token`,
    );
    const starts: number[] = [];
    const sources: string[] = [];
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString()) as {
        type: string;
        request?: SubmissionRequest;
      };
      if (message.type !== "submit_request" || !message.request) return;
      starts.push(Date.now());
      const request = message.request;
      assert.equal(
        request.sourceHash,
        createHash("sha256").update(request.sourceCode).digest("hex"),
      );
      if (oj === "hdu") assert.ok(request.sourceCode.trim().length > 50);
      sources.push(request.sourceCode);
      socket.send(
        JSON.stringify({
          type: "ack",
          protocolVersion: PROTOCOL_VERSION,
          jobId: request.jobId,
        }),
      );
      socket.send(
        JSON.stringify({
          type: "diagnostic",
          protocolVersion: PROTOCOL_VERSION,
          diagnostic: {
            browserVersion: "0.0.106",
            timestamp: new Date().toISOString(),
            jobs: [
              {
                jobId: request.jobId,
                oj: request.oj,
                problemId: request.problem.id,
                diagnosticTimeline: [
                  diagnostic("adapter_matched"),
                  diagnostic("attempt_reserved"),
                  diagnostic("adapter_submit_started"),
                  diagnostic("adapter_submit_returned", "submissionId=123"),
                ],
              },
            ],
          },
        }),
      );
      for (const [sequence, state] of [
        [1, "dispatched"],
        [2, "submitted"],
        [3, "accepted"],
      ] as const) {
        socket.send(
          JSON.stringify({
            type: "event",
            protocolVersion: PROTOCOL_VERSION,
            event: {
              protocolVersion: PROTOCOL_VERSION,
              jobId: request.jobId,
              sequence,
              state,
              verdict: state === "accepted" ? "Accepted" : undefined,
              submissionId: "123",
              detailUrl:
                oj === "hdu"
                  ? "https://acm.hdu.edu.cn/status.php?pid=1000&first=124"
                  : "https://codeforces.com/contest/4/submission/123",
              timestamp: new Date().toISOString(),
            },
          }),
        );
      }
    });
    await new Promise<void>((resolve) => socket.once("open", () => resolve()));
    await server.waitForBrowser(1_000);
    const runner = new LiveSubmissionRunner(server);
    const completed: string[] = [];
    const report = await runner.run({
      manifest,
      manifestPath: path.join(directory, "manifest.json"),
      cases,
      reportDirectory: path.join(directory, "reports"),
      onCaseResult: (result) => completed.push(result.caseId),
    });
    assert.deepEqual(
      report.results.map((result) => result.status),
      ["passed", "passed"],
    );
    assert.deepEqual(
      report.results.map((result) => ({
        target: result.target,
        oj: result.oj,
        language: result.language,
        problem: result.problem,
      })),
      cases.map((item) => ({
        target: "target" in item ? item.target : undefined,
        oj: item.oj,
        language: item.language,
        problem: item.problem,
      })),
    );
    assert.equal(starts.length, 2);
    assert.deepEqual(completed, ["first", "second"]);
    assert.ok(starts[1] - starts[0] >= 45);
    assert.notEqual(sources[0], sources[1]);
    assert.match(sources[0], /\/\/ exCPH [0-9a-f]{8}\n$/);
    assert.match(sources[1], /\/\/ exCPH [0-9a-f]{8}\n$/);
    socket.close();
    await server.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });
}

test("all HDU fixtures meet source limits before hashing and retain their marker", () => {
  const manifestPath = path.resolve(
    __dirname,
    "..",
    "..",
    "catalog",
    "all-ojs-smoke.json",
  );
  const cases = resolveCases(
    loadManifest(manifestPath),
    manifestPath,
    {},
  ).filter((item) => item.oj === "hdu");
  assert.equal(cases.length, 7);
  for (const item of cases) {
    const source = prepareLiveSource(
      fs.readFileSync(item.sourceFile, "utf8"),
      item.language,
      item.oj,
    );
    assert.ok(source.trim().length > 50, item.id);
    assert.ok(Buffer.byteLength(source) <= 65536, item.id);
    assert.match(source, /\/\/ exCPH [0-9a-f]{8}\n$/);
    assert.equal(source.includes("\r"), false);
  }
  const short = "int main(){return 1;}";
  assert.match(
    prepareLiveSource(short, "cpp", "hdu"),
    /HDU minimum source length padding/,
  );
  assert.doesNotMatch(
    prepareLiveSource(short, "cpp", "codeforces"),
    /HDU minimum/,
  );
});

test("the compacted HDU matrix keeps one strict RE probe and rejects WA", () => {
  const manifestPath = path.resolve(
    __dirname,
    "..",
    "..",
    "catalog",
    "all-ojs-smoke.json",
  );
  const cases = resolveCases(loadManifest(manifestPath), manifestPath, {});
  const probes = cases.filter(
    (candidate) =>
      candidate.target === "hdu" && candidate.expected.join("/") === "RE",
  );
  assert.equal(probes.length, 1);
  const item = probes[0];
  assert.ok(item);
  assert.equal(item.language, "cpp");
  assert.deepEqual(item.expected, ["RE"]);
  assert.match(item.sourceFile, /fixtures[/\\]hdu[/\\]a-plus-b[/\\]/);
  const source = fs.readFileSync(item.sourceFile, "utf8");
  assert.match(source, /void \(\*volatile recurse\)\(\) = overflow_stack;/);
  assert.match(source, /volatile char frame\[4096\] = \{\};/);
  assert.match(source, /recurse\(\);\s*observed = frame\[0\];/);
  assert.doesNotMatch(source, /__builtin_trap|abort\(/);
  assert.match(item.notes ?? "", /Recursive stack-overflow/);
  assert.match(item.notes ?? "", /not yet live-confirmed/);

  const events: SubmissionEvent[] = (
    ["dispatched", "submitted", "rejected"] as const
  ).map((state, index) => ({
    protocolVersion: PROTOCOL_VERSION,
    jobId: "job",
    sequence: index + 1,
    state,
    submissionId: "123",
    detailUrl: "https://acm.hdu.edu.cn/status.php?first=123",
    verdict: state === "rejected" ? "Wrong Answer" : undefined,
    timestamp: new Date().toISOString(),
  }));
  const diagnostics: BrowserDiagnostic[] = [
    {
      browserVersion: "0.0.122",
      timestamp: new Date().toISOString(),
      jobs: [
        {
          jobId: "job",
          oj: "hdu",
          problemId: "1000",
          diagnosticTimeline: [
            diagnostic("adapter_matched"),
            diagnostic("attempt_reserved"),
            diagnostic("adapter_submit_started"),
            diagnostic("adapter_submit_returned", "submissionId=123"),
          ],
        },
      ],
    },
  ];
  const result = evaluateCase(
    item,
    "job",
    "hash",
    events[0].timestamp,
    events[2],
    events,
    diagnostics,
  );
  assert.equal(result.actualCode, "WA");
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /Expected RE but received WA/);
});

test("treats an unavailable cataloged language as drift instead of a skip", () => {
  const item = {
    ...liveCase("codeforces-language-cpp", "answer.cpp"),
    target: "codeforces",
  };
  const terminal: SubmissionEvent = {
    protocolVersion: PROTOCOL_VERSION,
    jobId: "job",
    sequence: 1,
    state: "failed",
    error: {
      code: "unsupported_language",
      message: "No matching language on the live page.",
      retryable: false,
    },
    timestamp: new Date().toISOString(),
  };
  const result = evaluateCase(
    item,
    "job",
    "hash",
    new Date().toISOString(),
    terminal,
    [terminal],
    [],
  );
  assert.equal(result.status, "failed");
  assert.match(result.reason ?? "", /Language catalog drift/);
});

const liveCase = (id: string, sourceFile: string) => ({
  id,
  oj: "codeforces" as const,
  problem: {
    url: "https://codeforces.com/problemset/problem/4/A",
    id: "4A",
    contestId: "4",
    index: "A",
  },
  language: "cpp" as const,
  sourceFile,
  expected: ["AC" as const],
});

const diagnostic = (stage: string, detail?: string) => ({
  timestamp: new Date().toISOString(),
  stage,
  detail,
});
