import test from "node:test";
import assert from "node:assert/strict";
import { isParsedTask, isSubmissionEvent } from "../index";

const event = (state: string, sequence = 1) => ({
  protocolVersion: 1,
  jobId: "fixture-job",
  sequence,
  state,
  timestamp: new Date(0).toISOString(),
});

test("parsed task validation rejects incomplete browser results", () => {
  const valid = {
    name: "A. Watermelon",
    group: "Codeforces",
    url: "https://codeforces.com/problemset/problem/4/A",
    interactive: false,
    memoryLimit: 256,
    timeLimit: 1000,
    tests: [{ input: "8", output: "YES" }],
    testType: "single",
    input: { type: "stdin" },
    output: { type: "stdout" },
    languages: { java: { mainClass: "Main", taskClass: "Watermelon" } },
    batch: { id: "batch", size: 1 },
    cph: {
      schemaVersion: 1,
      oj: "codeforces",
      problemId: "4A",
      contestId: "4",
      index: "A",
      canonicalUrl: "https://codeforces.com/problemset/problem/4/A",
      sourceUrl: "https://codeforces.com/problemset/problem/4/A",
      parser: "cph-browser/codeforces",
      parsedAt: new Date(0).toISOString(),
    },
  };
  assert.equal(isParsedTask(valid), true);
  assert.equal(isParsedTask({ ...valid, tests: [] }), false);
  assert.equal(
    isParsedTask({ ...valid, url: "https://example.com/p/1" }),
    false,
  );
  assert.equal(
    isParsedTask({
      ...valid,
      cph: { ...valid.cph, problemId: "5A" },
    }),
    false,
  );
  assert.equal(
    isParsedTask({
      ...valid,
      cph: { ...valid.cph, parser: "competitive-companion" },
    }),
    false,
  );
});

test("event validation rejects malformed and wrong-version payloads", () => {
  assert.equal(isSubmissionEvent(event("judging")), true);
  assert.equal(
    isSubmissionEvent({ ...event("judging"), protocolVersion: 2 }),
    false,
  );
  assert.equal(
    isSubmissionEvent({ ...event("judging"), sequence: "1" }),
    false,
  );
  assert.equal(isSubmissionEvent(null), false);
});
