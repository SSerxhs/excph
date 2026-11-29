import assert from "assert/strict";
import test from "node:test";
import type { SubmissionEvent } from "@cph/protocol";
import {
  classifyEvent,
  isUnsupportedLanguage,
  matchesExpected,
} from "../verdict";

const event = (
  state: SubmissionEvent["state"],
  verdict?: string,
): SubmissionEvent => ({
  protocolVersion: 1,
  jobId: "job",
  sequence: 1,
  state,
  verdict,
  timestamp: new Date(0).toISOString(),
});

test("classifies detailed production verdicts", () => {
  assert.equal(
    classifyEvent("codeforces", event("rejected", "WRONG_ANSWER")),
    "WA",
  );
  assert.equal(
    classifyEvent("atcoder", event("rejected", "Memory Limit Exceeded")),
    "MLE",
  );
  assert.equal(classifyEvent("qoj", event("rejected", "Compile Error")), "CE");
  assert.equal(classifyEvent("qoj", event("rejected", "TL")), "TLE");
  assert.equal(classifyEvent("qoj", event("rejected", "ML")), "MLE");
  assert.equal(matchesExpected("TLE", ["OLE", "TLE", "RE", "WA"]), true);
  assert.equal(matchesExpected("RE", ["ILE", "RE"]), true);
});

test("recognizes unsupported language failures", () => {
  assert.equal(
    isUnsupportedLanguage({
      ...event("failed"),
      error: {
        code: "unsupported_language",
        message: "Current OJ does not support Rust.",
        retryable: false,
      },
    }),
    true,
  );
});
