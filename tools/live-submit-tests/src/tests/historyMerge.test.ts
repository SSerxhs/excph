import assert from "assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import test from "node:test";
import { loadManifest, resolveCases } from "../manifest";
import { loadRecentCaseResults } from "../uiServer";
import type { CaseResult, LiveCase } from "../types";

test("merged Codeforces history preserves exact routes without rewriting reports", () => {
  const manifestPath = path.resolve(
    __dirname,
    "..",
    "..",
    "catalog",
    "all-ojs-smoke.json",
  );
  const cases = resolveCases(loadManifest(manifestPath), manifestPath, {});
  const find = (id: string): LiveCase => {
    const item = cases.find((candidate) => candidate.id === id);
    assert.ok(item, id);
    return item;
  };
  const accepted = find("codeforces-accepted");
  const wrongAnswer = find("codeforces-wrong-answer");
  const timeLimit = find("codeforces-time-limit");
  const probe = find("codeforces-language-rust");
  const gym = find("smoke-codeforces-gym-accepted");
  const nowcoder = find("nowcoder-acm-accepted");
  const libreoj = find("libreoj-accepted");
  const timestamp = "2026-09-06T12:00:00.000Z";
  let submission = 100;
  const record = (
    item: LiveCase,
    caseId: string,
    target: string,
  ): CaseResult => ({
    caseId,
    target,
    oj: item.oj,
    problem: item.problem,
    language: item.language,
    jobId: caseId,
    status: "passed",
    expected: item.expected,
    scenario: item.scenario,
    actualCode: item.expected[0],
    submissionId: String(++submission),
    events: [],
    diagnostics: [],
    sourceHash: "hash",
    startedAt: timestamp,
    finishedAt: timestamp,
  });
  const oldAccepted = record(
    accepted,
    "codeforces-contest-accepted",
    "codeforces-contest",
  );
  const oldTimeLimit = record(
    timeLimit,
    "codeforces-problemset-time-limit",
    "codeforces-problemset",
  );
  const results: CaseResult[] = [
    oldAccepted,
    record(
      wrongAnswer,
      "codeforces-contest-wrong-answer",
      "codeforces-contest",
    ),
    oldTimeLimit,
    record(probe, "codeforces-contest-language-rust", "codeforces-contest"),
    record(gym, gym.id, "codeforces-problemset"),
    record(nowcoder, nowcoder.id, "nowcoder-acm"),
    {
      ...oldAccepted,
      caseId: "codeforces-problemset-accepted",
      target: "codeforces-problemset",
      problem: {
        ...accepted.problem,
        url: "https://codeforces.com/problemset/problem/4/A",
      },
    },
    { ...oldAccepted, problem: undefined },
    { ...oldAccepted, oj: undefined },
    { ...oldAccepted, target: "nowcoder-acm" },
    { ...oldTimeLimit, language: "cpp" },
    {
      ...record(libreoj, libreoj.id, "libreoj"),
      problem: { url: "https://loj.ac/p/1000", id: "1000", index: "1000" },
    },
  ];
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "excph-history-merge-"),
  );
  try {
    const reportPath = path.join(directory, "legacy.json");
    const original = JSON.stringify({
      schemaVersion: 1,
      runId: "legacy",
      manifestPath,
      startedAt: timestamp,
      finishedAt: timestamp,
      results,
    });
    fs.writeFileSync(reportPath, original);
    const history = loadRecentCaseResults(directory, cases);
    const retained = [accepted, wrongAnswer, timeLimit, probe, gym, nowcoder];
    assert.deepEqual(
      Object.keys(history).sort(),
      retained.map((item) => item.id).sort(),
    );
    for (const item of retained) {
      assert.equal(history[item.id].length, 1, item.id);
      assert.equal(history[item.id][0].caseId, item.id);
      assert.equal(history[item.id][0].target, item.target);
    }
    assert.equal(
      history[accepted.id][0].submissionId,
      oldAccepted.submissionId,
    );
    assert.equal(
      history[timeLimit.id][0].submissionId,
      oldTimeLimit.submissionId,
    );
    assert.equal(fs.readFileSync(reportPath, "utf8"), original);

    const explicitOldCase = {
      ...accepted,
      id: oldAccepted.caseId,
      target: "codeforces-contest",
    };
    const explicitHistory = loadRecentCaseResults(directory, [
      ...cases,
      explicitOldCase,
    ]);
    assert.equal(
      explicitHistory[explicitOldCase.id][0].caseId,
      explicitOldCase.id,
    );
    assert.equal(explicitHistory[accepted.id], undefined);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
