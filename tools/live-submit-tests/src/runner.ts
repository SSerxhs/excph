import crypto from "crypto";
import fs from "fs";
import path from "path";
import {
  PROTOCOL_VERSION,
  isTerminalState,
  type BrowserDiagnostic,
  type SubmissionEvent,
  type SubmissionRequest,
} from "@cph/protocol";
import { LiveProtocolServer } from "./server";
import type { CaseResult, LiveCase, LiveManifest, LiveReport } from "./types";
import {
  classifyEvent,
  isUnsupportedLanguage,
  matchesExpected,
} from "./verdict";

export type RunnerOptions = {
  manifest: LiveManifest;
  manifestPath: string;
  cases: LiveCase[];
  reportDirectory: string;
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onCaseResult?: (result: CaseResult) => void;
  onSubmissionEvent?: (event: SubmissionEvent) => void;
};

export const canWaitForUserAction = (event: SubmissionEvent): boolean =>
  event.state === "needs_user_action" &&
  event.error?.code === "user_action_required" &&
  event.error?.retryable === true;

export class LiveSubmissionRunner {
  private current:
    { jobId: string; submissionId?: string; terminal: boolean } | undefined;

  public constructor(private readonly server: LiveProtocolServer) {}

  public async run(options: RunnerOptions): Promise<LiveReport> {
    const runId = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const results: CaseResult[] = [];
    const lastSubmissionAt = new Map<string, number>();
    const abort = (): void => this.cancelCurrent();
    options.signal?.addEventListener("abort", abort);
    try {
      for (let index = 0; index < options.cases.length; index += 1) {
        if (options.signal?.aborted)
          throw new Error("Live submission batch was cancelled.");
        if (index > 0) {
          await delay(
            options.intervalMs ??
              options.manifest.defaults?.intervalMs ??
              5_000,
            options.signal,
          );
        }
        const item = options.cases[index];
        const previousSubmissionAt = lastSubmissionAt.get(item.oj);
        if (item.submissionIntervalMs && previousSubmissionAt !== undefined) {
          await delay(
            Math.max(
              0,
              item.submissionIntervalMs - (Date.now() - previousSubmissionAt),
            ),
            options.signal,
          );
        }
        lastSubmissionAt.set(item.oj, Date.now());
        const result = await this.runCase(
          runId,
          item,
          options.timeoutMs ??
            item.timeoutMs ??
            options.manifest.defaults?.timeoutMs ??
            10 * 60_000,
          options.signal,
          options.onSubmissionEvent,
        );
        results.push(result);
        persistRunState(
          options.reportDirectory,
          runId,
          startedAt,
          options.manifestPath,
          results,
        );
        options.onCaseResult?.(result);
        if (result.status === "blocked") break;
      }
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }
    const report: LiveReport = {
      schemaVersion: 1,
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      manifestPath: path.resolve(options.manifestPath),
      results,
    };
    writeReports(options.reportDirectory, report);
    return report;
  }

  private async runCase(
    runId: string,
    item: LiveCase,
    timeoutMs: number,
    signal?: AbortSignal,
    onSubmissionEvent?: (event: SubmissionEvent) => void,
  ): Promise<CaseResult> {
    const startedAt = new Date().toISOString();
    const jobId = crypto.randomUUID();
    const sourceCode = prepareLiveSource(
      fs.readFileSync(item.sourceFile, "utf8"),
      item.language,
      item.oj,
    );
    const sourceHash = crypto
      .createHash("sha256")
      .update(sourceCode.replace(/\r\n?/g, "\n"))
      .digest("hex");
    const request: SubmissionRequest = {
      protocolVersion: PROTOCOL_VERSION,
      jobId,
      oj: item.oj,
      problem: item.problem,
      language: item.language,
      sourceCode,
      sourceHash,
      createdAt: new Date().toISOString(),
    };
    const events: SubmissionEvent[] = [];
    const diagnostics: BrowserDiagnostic[] = [];
    this.current = { jobId, terminal: false };

    try {
      const terminal = await this.dispatchAndWait(
        request,
        events,
        diagnostics,
        timeoutMs,
        signal,
        onSubmissionEvent,
      );
      this.current.submissionId =
        terminal.submissionId ?? latest(events, "submissionId");
      this.current.terminal = isTerminalState(terminal.state);
      if (terminal.state === "needs_user_action") {
        this.cancelCurrent();
        this.current.terminal = true;
      }
      await delay(150);
      const result = evaluateCase(
        item,
        jobId,
        sourceHash,
        startedAt,
        terminal,
        events,
        diagnostics,
      );
      return canWaitForUserAction(terminal)
        ? {
            ...result,
            reason: `Manual browser verification timed out; the batch was stopped. ${result.reason ?? ""}`,
          }
        : result;
    } catch (error) {
      this.cancelCurrent();
      return {
        caseId: item.id,
        target: item.target,
        oj: item.oj,
        problem: item.problem,
        language: item.language,
        jobId,
        status: "failed",
        expected: item.expected,
        scenario: item.scenario,
        reason: error instanceof Error ? error.message : String(error),
        events,
        diagnostics,
        sourceHash,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
    } finally {
      this.current = undefined;
    }
  }

  private dispatchAndWait(
    request: SubmissionRequest,
    events: SubmissionEvent[],
    diagnostics: BrowserDiagnostic[],
    timeoutMs: number,
    signal?: AbortSignal,
    onSubmissionEvent?: (event: SubmissionEvent) => void,
  ): Promise<SubmissionEvent> {
    return new Promise((resolve, reject) => {
      let acknowledged = false;
      let lastEvent: SubmissionEvent | undefined;
      const seenSequences = new Set<number>();
      const timeout = setTimeout(() => {
        if (lastEvent && canWaitForUserAction(lastEvent)) {
          finish(undefined, lastEvent);
          return;
        }
        finish(
          new Error(
            `Case timed out after ${timeoutMs}ms waiting for ${request.oj}.`,
          ),
        );
      }, timeoutMs);
      const ackTimeout = setTimeout(() => {
        if (!acknowledged)
          finish(
            new Error(
              "Browser did not acknowledge the submission job within 15 seconds.",
            ),
          );
      }, 15_000);
      const offAck = this.server.onAck((jobId) => {
        if (jobId !== request.jobId) return;
        acknowledged = true;
        clearTimeout(ackTimeout);
      });
      const offEvent = this.server.onSubmissionEvent((event) => {
        if (event.jobId !== request.jobId || seenSequences.has(event.sequence))
          return;
        seenSequences.add(event.sequence);
        events.push(event);
        lastEvent = event;
        onSubmissionEvent?.(event);
        if (event.submissionId && this.current)
          this.current.submissionId = event.submissionId;
        if (
          (event.state === "needs_user_action" &&
            !canWaitForUserAction(event)) ||
          isTerminalState(event.state)
        ) {
          finish(undefined, event);
        }
      });
      const offDiagnostic = this.server.onDiagnostic((diagnostic) => {
        if (diagnostic.jobs.some((job) => job.jobId === request.jobId)) {
          diagnostics.push(diagnostic);
        }
      });
      const onAbort = (): void =>
        finish(new Error("Live submission case was cancelled."));
      signal?.addEventListener("abort", onAbort);

      const finish = (error?: Error, event?: SubmissionEvent): void => {
        clearTimeout(timeout);
        clearTimeout(ackTimeout);
        offAck();
        offEvent();
        offDiagnostic();
        signal?.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else if (event) resolve(event);
      };

      try {
        this.server.sendSubmission(request);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private cancelCurrent(): void {
    if (!this.current || this.current.terminal) return;
    if (this.current.submissionId) {
      this.server.stopTracking(this.current.jobId, this.current.submissionId);
    } else {
      this.server.cancel(this.current.jobId);
    }
  }
}

export const evaluateCase = (
  item: LiveCase,
  jobId: string,
  sourceHash: string,
  startedAt: string,
  terminal: SubmissionEvent,
  events: SubmissionEvent[],
  diagnostics: BrowserDiagnostic[],
): CaseResult => {
  const base = {
    caseId: item.id,
    target: item.target,
    oj: item.oj,
    problem: item.problem,
    language: item.language,
    jobId,
    expected: item.expected,
    scenario: item.scenario,
    submissionId: terminal.submissionId ?? latest(events, "submissionId"),
    detailUrl: terminal.detailUrl ?? latest(events, "detailUrl"),
    events,
    diagnostics,
    sourceHash,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
  if (terminal.state === "needs_user_action") {
    return {
      ...base,
      status: "blocked",
      reason:
        terminal.error?.message ?? "The OJ requires manual browser action.",
    };
  }
  if (terminal.state === "failed") {
    if (isUnsupportedLanguage(terminal)) {
      if (item.target) {
        return {
          ...base,
          status: "failed",
          reason: `Language catalog drift for ${item.target}/${item.language}: ${
            terminal.error?.message ??
            "the live page did not expose the cataloged language"
          }.`,
        };
      }
      return {
        ...base,
        status: "skipped",
        reason: terminal.error?.message ?? "Unsupported language.",
      };
    }
    return {
      ...base,
      status: "failed",
      reason: terminal.error?.message ?? "Submission failed.",
    };
  }
  const actualCode = classifyEvent(item.oj, terminal);
  const states = new Set(events.map((event) => event.state));
  const missingStates = ["dispatched", "submitted"].filter(
    (state) => !states.has(state as SubmissionEvent["state"]),
  );
  if (missingStates.length > 0) {
    return {
      ...base,
      status: "failed",
      actualCode,
      reason: `Missing production states: ${missingStates.join(", ")}.`,
    };
  }
  const evidenceError = productionEvidenceError(jobId, diagnostics);
  if (evidenceError) {
    return {
      ...base,
      status: "failed",
      actualCode,
      reason: evidenceError,
    };
  }
  if (!base.submissionId || !base.detailUrl) {
    return {
      ...base,
      status: "failed",
      actualCode,
      reason: "Terminal event is missing submission ID or detail URL.",
    };
  }
  if (!matchesExpected(actualCode, item.expected)) {
    return {
      ...base,
      status: "failed",
      actualCode,
      reason: `Expected ${item.expected.join("/")} but received ${actualCode} (${terminal.verdict ?? "no raw verdict"}).`,
    };
  }
  return { ...base, status: "passed", actualCode };
};

export const productionEvidenceError = (
  jobId: string,
  diagnostics: BrowserDiagnostic[],
): string | undefined => {
  const stages = diagnostics
    .flatMap((diagnostic) => diagnostic.jobs)
    .filter((job) => job.jobId === jobId)
    .flatMap((job) => job.diagnosticTimeline ?? []);
  const names = new Set(stages.map((entry) => entry.stage));
  const required = [
    "adapter_matched",
    "attempt_reserved",
    "adapter_submit_started",
  ];
  const missing = required.filter((stage) => !names.has(stage));
  if (missing.length > 0)
    return `Missing production submission diagnostics: ${missing.join(", ")}.`;
  const receiptEvidence = stages.some(
    (entry) =>
      (entry.stage === "adapter_submit_returned" &&
        /submissionId=/.test(entry.detail ?? "")) ||
      ([
        "direct_receipt",
        "receipt_recovery_finished",
        "tracking_started",
      ].includes(entry.stage) &&
        /submissionId=/.test(entry.detail ?? "")),
  );
  if (!receiptEvidence)
    return "Missing production receipt or tracking diagnostics.";
  return undefined;
};

export const prepareLiveSource = (
  source: string,
  language: LiveCase["language"],
  oj: LiveCase["oj"],
): string => {
  const prefix =
    language === "python" || language === "ruby"
      ? "#"
      : language === "haskell"
        ? "--"
        : "//";
  const marker = crypto.randomBytes(4).toString("hex");
  const body = source.replace(/\r\n?/g, "\n").replace(/\s+$/u, "");
  const marked = `${body}\n${prefix} exCPH ${marker}\n`;
  if (oj !== "hdu" || marked.trim().length > 50) return marked;
  return `${body}\n${prefix} HDU minimum source length padding.\n${prefix} exCPH ${marker}\n`;
};

const delay = (milliseconds: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const finish = (): void => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    const abort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(new Error("Live submission batch was cancelled."));
    };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });

const persistRunState = (
  directory: string,
  runId: string,
  startedAt: string,
  manifestPath: string,
  results: CaseResult[],
): void => {
  fs.mkdirSync(path.join(directory, ".runs"), { recursive: true });
  fs.writeFileSync(
    path.join(directory, ".runs", `${runId}.json`),
    JSON.stringify(
      {
        schemaVersion: 1,
        runId,
        startedAt,
        manifestPath: path.resolve(manifestPath),
        results,
      },
      null,
      2,
    ),
  );
};

const writeReports = (directory: string, report: LiveReport): void => {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, `${report.runId}.json`),
    JSON.stringify(report, null, 2),
  );
  fs.writeFileSync(path.join(directory, `${report.runId}.xml`), junit(report));
};

const junit = (report: LiveReport): string => {
  const failures = report.results.filter(
    (result) => result.status === "failed",
  ).length;
  const skipped = report.results.filter((result) =>
    ["blocked", "skipped"].includes(result.status),
  ).length;
  const cases = report.results
    .map((result) => {
      const detail =
        result.status === "failed"
          ? `<failure message="${xml(result.reason ?? "failed")}"/>`
          : ["blocked", "skipped"].includes(result.status)
            ? `<skipped message="${xml(result.reason ?? result.status)}"/>`
            : "";
      return `<testcase name="${xml(result.caseId)}">${detail}</testcase>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><testsuite name="exCPH live submissions" tests="${report.results.length}" failures="${failures}" skipped="${skipped}">${cases}</testsuite>`;
};

const xml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[character]!,
  );

const latest = <K extends "submissionId" | "detailUrl">(
  events: SubmissionEvent[],
  key: K,
): SubmissionEvent[K] =>
  events
    .slice()
    .reverse()
    .map((event) => event[key])
    .find((value) => Boolean(value));
