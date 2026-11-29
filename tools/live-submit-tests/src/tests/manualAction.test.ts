import assert from "assert/strict";
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import test from "node:test";
import { WebSocket } from "ws";
import {
  PROTOCOL_VERSION,
  type SubmissionEvent,
  type SubmissionRequest,
} from "@cph/protocol";
import { LiveProtocolServer } from "../server";
import { LiveSubmissionRunner } from "../runner";
import type { CaseResult, LiveCase, LiveManifest } from "../types";

for (const mode of [
  "resume",
  "timeout",
  "ambiguous",
  "cancel",
  "tracked-timeout",
] as const) {
  test(
    `manual gate ${mode} preserves single-job ownership`,
    { timeout: 10_000 },
    async () => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "excph-manual-"));
      const sourceFile = path.join(directory, "answer.cpp");
      fs.writeFileSync(sourceFile, "int main() { return 0; }");
      const cases = ["first", "second"].map((id): LiveCase => ({
        id,
        oj: "atcoder",
        language: "cpp",
        sourceFile,
        expected: ["AC"],
        scenario: "accepted",
        problem: {
          url: "https://atcoder.jp/contests/abc086/tasks/abc086_a",
          id: "abc086_a",
          contestId: "abc086",
        },
      }));
      const manifest: LiveManifest = {
        schemaVersion: 1,
        cases,
        defaults: { intervalMs: 0 },
      };
      const server = new LiveProtocolServer({ port: 0 });
      await server.start();
      const socket = new WebSocket(
        `ws://127.0.0.1:${server.listeningPort()}/cph-submit/ws?token=test-token`,
      );
      const requests: SubmissionRequest[] = [];
      const controls: Array<{
        type: string;
        jobId?: string;
        submissionId?: string;
      }> = [];
      const completed: CaseResult[] = [];
      const abort = new AbortController();
      let signalGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        signalGate = resolve;
      });
      let signalControl!: () => void;
      const controlReceived = new Promise<void>((resolve) => {
        signalControl = resolve;
      });
      const send = (
        request: SubmissionRequest,
        sequence: number,
        state: SubmissionEvent["state"],
        detail: Partial<SubmissionEvent> = {},
      ): void => {
        socket.send(
          JSON.stringify({
            type: "event",
            protocolVersion: PROTOCOL_VERSION,
            event: {
              protocolVersion: PROTOCOL_VERSION,
              jobId: request.jobId,
              sequence,
              state,
              timestamp: new Date().toISOString(),
              ...detail,
            },
          }),
        );
      };
      const finish = (request: SubmissionRequest, sequence = 2): void => {
        socket.send(
          JSON.stringify({
            type: "diagnostic",
            protocolVersion: PROTOCOL_VERSION,
            diagnostic: {
              browserVersion: "0.0.124",
              timestamp: new Date().toISOString(),
              jobs: [
                {
                  jobId: request.jobId,
                  oj: request.oj,
                  problemId: request.problem.id,
                  diagnosticTimeline: [
                    "adapter_matched",
                    "attempt_reserved",
                    "adapter_submit_started",
                    "adapter_submit_returned",
                  ].map((stage) => ({
                    stage,
                    timestamp: new Date().toISOString(),
                    detail:
                      stage === "adapter_submit_returned"
                        ? "submissionId=123"
                        : undefined,
                  })),
                },
              ],
            },
          }),
        );
        const receipt = {
          submissionId: "123",
          detailUrl: "https://atcoder.jp/contests/abc086/submissions/123",
        };
        send(request, sequence, "submitted", receipt);
        send(request, sequence + 1, "accepted", { ...receipt, verdict: "AC" });
      };
      socket.on("message", (raw) => {
        const message = JSON.parse(raw.toString()) as {
          type: string;
          request?: SubmissionRequest;
          jobId?: string;
          submissionId?: string;
        };
        if (message.type === "cancel" || message.type === "stop_tracking") {
          controls.push(message);
          if (message.jobId === requests[0]?.jobId) signalControl();
        }
        if (message.type !== "submit_request" || !message.request) return;
        const request = message.request;
        requests.push(request);
        socket.send(
          JSON.stringify({
            type: "ack",
            protocolVersion: PROTOCOL_VERSION,
            jobId: request.jobId,
          }),
        );
        send(request, 1, "dispatched");
        if (requests.length > 1) {
          finish(request);
          return;
        }
        if (mode === "tracked-timeout") {
          send(request, 2, "submitted", {
            submissionId: "123",
            detailUrl: "https://atcoder.jp/contests/abc086/submissions/123",
          });
        }
        send(request, mode === "tracked-timeout" ? 3 : 2, "needs_user_action", {
          error: {
            code:
              mode === "ambiguous"
                ? "ambiguous_submit_result"
                : "user_action_required",
            message: "Complete browser verification.",
            retryable: mode !== "ambiguous",
          },
        });
      });
      try {
        await new Promise<void>((resolve) => socket.once("open", resolve));
        await server.waitForBrowser(1_000);
        const running = new LiveSubmissionRunner(server).run({
          manifest,
          manifestPath: path.join(directory, "manifest.json"),
          cases,
          reportDirectory: path.join(directory, "reports"),
          timeoutMs: mode.includes("timeout") ? 300 : 2_000,
          signal: abort.signal,
          onCaseResult: (result) => completed.push(result),
          onSubmissionEvent: (event) => {
            if (event.state === "needs_user_action") signalGate();
          },
        });
        await gate;
        if (mode === "resume" || mode === "cancel") {
          await new Promise((resolve) => setTimeout(resolve, 20));
          assert.equal(requests.length, 1);
          assert.equal(completed.length, 0);
        }
        if (mode === "cancel") {
          abort.abort();
          await assert.rejects(running, /batch was cancelled/);
          await controlReceived;
          assert.equal(requests.length, 1);
          assert.ok(
            controls.some(
              (message) =>
                message.type === "cancel" &&
                message.jobId === requests[0].jobId,
            ),
          );
        } else {
          if (mode === "resume") {
            const snapshot = requests[0].sourceCode;
            fs.writeFileSync(sourceFile, "int main() { return 1; }");
            finish(requests[0], 3);
            assert.equal(
              requests[0].sourceHash,
              createHash("sha256").update(snapshot).digest("hex"),
            );
          }
          const report = await running;
          if (mode === "resume") {
            assert.deepEqual(
              report.results.map((item) => item.status),
              ["passed", "passed"],
            );
            assert.equal(requests.length, 2);
            assert.notEqual(requests[0].jobId, requests[1].jobId);
            assert.ok(requests[0].sourceCode.includes("return 0"));
            assert.ok(requests[1].sourceCode.includes("return 1"));
            assert.equal(controls.length, 0);
          } else {
            await controlReceived;
            assert.equal(report.results.length, 1);
            assert.equal(report.results[0].status, "blocked");
            assert.equal(requests.length, 1);
            if (mode.includes("timeout"))
              assert.match(
                report.results[0].reason ?? "",
                /verification timed out/,
              );
            const operation =
              mode === "tracked-timeout" ? "stop_tracking" : "cancel";
            assert.ok(
              controls.some(
                (message) =>
                  message.type === operation &&
                  message.jobId === requests[0].jobId,
              ),
            );
            if (mode === "tracked-timeout") {
              assert.equal(report.results[0].submissionId, "123");
              assert.ok(!controls.some((message) => message.type === "cancel"));
            }
          }
        }
      } finally {
        socket.close();
        await server.stop();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
  );
}
