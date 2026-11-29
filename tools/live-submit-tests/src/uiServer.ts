import crypto from "crypto";
import fs from "fs";
import http from "http";
import path from "path";
import type { LanguageId, SubmissionEvent } from "@cph/protocol";
import type { OjCatalog } from "./discover";
import { readRequiredBrowserVersion } from "./browserVersion";
import { loadManifest, resolveCases } from "./manifest";
import { canWaitForUserAction, LiveSubmissionRunner } from "./runner";
import { LiveProtocolServer } from "./server";
import type { CaseResult, LiveCase, LiveManifest, LiveReport } from "./types";
import { classifyEvent, matchesExpected } from "./verdict";

type UiStatus =
  | "idle"
  | "waiting_for_browser"
  | "waiting_for_user_action"
  | "running"
  | "cancelling"
  | "completed"
  | "blocked"
  | "failed";

type UiEvent = {
  id: number;
  type:
    | "status"
    | "submission"
    | "case-result"
    | "case-results"
    | "case-history"
    | "error";
  timestamp: string;
  detail: unknown;
};

type UiServerOptions = {
  manifestPath: string;
  catalogPath?: string;
  reportDirectory?: string;
  port?: number;
  browserTimeoutMs?: number;
  requiredBrowserVersion?: string;
};

export class LiveTestUiServer {
  private readonly token = crypto.randomBytes(24).toString("base64url");
  private readonly events: UiEvent[] = [];
  private readonly clients = new Set<http.ServerResponse>();
  private readonly server = http.createServer((request, response) => {
    void this.handle(request, response).catch((error) => {
      if (response.headersSent) {
        response.end();
        return;
      }
      this.json(response, 400, {
        error: error instanceof Error ? error.message : "invalid_request",
      });
    });
  });
  private readonly manifest: LiveManifest;
  private readonly cases: LiveCase[];
  private readonly catalog: OjCatalog;
  private readonly port: number;
  private readonly browserTimeoutMs: number;
  private readonly reportDirectory: string;
  private readonly requiredBrowserVersion: string;
  private status: UiStatus = "idle";
  private nextEventId = 1;
  private abort?: AbortController;
  private protocol?: LiveProtocolServer;

  public constructor(private readonly options: UiServerOptions) {
    this.port = options.port ?? 27122;
    this.browserTimeoutMs = options.browserTimeoutMs ?? 30_000;
    this.requiredBrowserVersion =
      options.requiredBrowserVersion ?? readRequiredBrowserVersion();
    this.reportDirectory =
      options.reportDirectory ??
      path.join(path.dirname(options.manifestPath), "..", "reports");
    this.manifest = loadManifest(options.manifestPath);
    this.catalog = JSON.parse(
      fs.readFileSync(
        options.catalogPath ??
          path.join(path.dirname(options.manifestPath), "ojs.json"),
        "utf8",
      ),
    ) as OjCatalog;
    this.cases = resolveCases(this.manifest, options.manifestPath, {});
  }

  public async start(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, "127.0.0.1", () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    return this.listeningPort();
  }

  public async stop(): Promise<void> {
    this.abort?.abort();
    await this.protocol?.stop();
    for (const client of this.clients) client.end();
    if (!this.server.listening) return;
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  public listeningPort(): number {
    const address = this.server.address();
    if (!address || typeof address === "string")
      throw new Error("Live test UI is not listening.");
    return address.port;
  }

  private async handle(
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/") {
      const html = fs
        .readFileSync(
          path.join(__dirname, "..", "public", "index.html"),
          "utf8",
        )
        .split("__UI_TOKEN__")
        .join(this.token);
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
        "cache-control": "no-store",
      });
      response.end(html);
      return;
    }
    if (request.method === "GET" && url.pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname === "/api/events" &&
      url.searchParams.get("token") === this.token
    ) {
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      response.write(": connected\n\n");
      this.clients.add(response);
      request.on("close", () => this.clients.delete(response));
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      this.json(response, 404, { error: "not_found" });
      return;
    }
    if (!this.authorized(request)) {
      this.json(response, 403, { error: "forbidden" });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/config") {
      const caseHistory = loadRecentCaseResults(
        this.reportDirectory,
        this.cases,
      );
      this.json(response, 200, {
        uiApiVersion: 5,
        requiredBrowserVersion: this.requiredBrowserVersion,
        status: this.status,
        manifestPath: path.resolve(this.options.manifestPath),
        defaults: this.manifest.defaults,
        ojs: this.catalog.ojs.map((oj) => ({
          id: oj.id,
          enabled: oj.enabled,
          languages: oj.languages,
          verdicts: Object.keys(oj.verdictAliases),
          notes: oj.notes,
        })),
        cases: this.cases.map((item) =>
          publicCase(item, caseHistory[item.id] ?? []),
        ),
        ojFilters: [
          ...new Set(this.cases.map((item) => item.target ?? item.oj)),
        ].sort(),
        languageFilters: [
          ...new Set(this.cases.map((item) => item.language)),
        ].sort(),
        events: this.events,
      });
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/run") {
      if (this.abort) {
        this.json(response, 409, { error: "batch_already_running" });
        return;
      }
      const body = await readJson(request);
      const oj = String(body.oj ?? "");
      const language = String(body.language ?? "");
      let caseIds: string[] | undefined;
      if (body.caseIds !== undefined) {
        if (
          !Array.isArray(body.caseIds) ||
          !body.caseIds.every((value) => typeof value === "string")
        ) {
          this.json(response, 400, {
            error: "invalid_case_selection",
          });
          return;
        }
        caseIds = [...new Set(body.caseIds)];
        if (caseIds.length === 0) {
          this.json(response, 400, {
            error: "invalid_case_selection",
          });
          return;
        }
      }
      const selected = selectUiCases(this.cases, {
        oj,
        language,
        caseIds,
      });
      if (caseIds && selected.length !== caseIds.length) {
        this.json(response, 400, {
          error: "invalid_case_selection",
        });
        return;
      }
      if (selected.length === 0) {
        this.json(response, 400, { error: "invalid_case_selection" });
        return;
      }
      const max = this.manifest.defaults?.maxSubmissions ?? 20;
      if (selected.length > max) {
        this.json(response, 400, {
          error: "submission_limit_exceeded",
          max,
        });
        return;
      }
      try {
        await this.prepareRun();
      } catch (error) {
        this.json(response, 409, {
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      this.json(response, 202, {
        accepted: true,
        count: selected.length,
      });
      void this.run(selected);
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/cancel") {
      if (!this.abort) {
        this.json(response, 409, { error: "no_active_batch" });
        return;
      }
      this.setStatus("cancelling");
      this.abort.abort();
      this.json(response, 202, { accepted: true });
      return;
    }
    this.json(response, 404, { error: "not_found" });
  }

  private async prepareRun(): Promise<void> {
    const abort = new AbortController();
    const protocol = new LiveProtocolServer({ pairingAllowed: true });
    this.abort = abort;
    this.protocol = protocol;
    this.setStatus("waiting_for_browser");
    try {
      await protocol.start();
    } catch (error) {
      await protocol.stop().catch(() => undefined);
      if (this.protocol === protocol) this.protocol = undefined;
      if (this.abort === abort) this.abort = undefined;
      this.setStatus("failed");
      throw error;
    }
  }

  private async run(cases: LiveCase[]): Promise<void> {
    const abort = this.abort;
    const protocol = this.protocol;
    if (!abort || !protocol) {
      throw new Error("Live submission protocol was not prepared.");
    }
    try {
      await protocol.waitForCompatibleBrowser(
        this.requiredBrowserVersion,
        this.browserTimeoutMs,
        abort.signal,
      );
      await delay(300);
      const resumed = protocol.pendingResumedJobs();
      if (resumed.length > 0) {
        protocol.clearPendingResumedJobs();
        throw new Error(
          `Browser backend sent ${resumed.length} old submission job(s). They were discarded without recovery. Reload the browser extension to activate the live-test isolation update, then start the batch again.`,
        );
      }
      this.setStatus("running");
      const publishSubmission = (event: SubmissionEvent): void => {
        if (canWaitForUserAction(event)) {
          this.setStatus("waiting_for_user_action");
        } else if (this.status === "waiting_for_user_action") {
          this.setStatus("running");
        }
        this.publish("submission", sanitizeEvent(event));
      };
      const runner = new LiveSubmissionRunner(protocol);
      const report = await runner.run({
        manifest: this.manifest,
        manifestPath: this.options.manifestPath,
        cases,
        reportDirectory: this.reportDirectory,
        signal: abort.signal,
        onSubmissionEvent: publishSubmission,
        onCaseResult: (result) =>
          this.publish(
            "case-result",
            publicResult(
              result,
              cases.find((item) => item.id === result.caseId),
            ),
          ),
      });
      this.publish(
        "case-results",
        report.results.map((result) =>
          publicResult(
            result,
            cases.find((item) => item.id === result.caseId),
          ),
        ),
      );
      this.publish(
        "case-history",
        loadRecentCaseResults(this.reportDirectory, this.cases),
      );
      this.setStatus(
        report.results.some((result) => result.status === "blocked")
          ? "blocked"
          : "completed",
      );
    } catch (error) {
      this.publish(
        "error",
        error instanceof Error ? error.message : String(error),
      );
      this.setStatus("failed");
    } finally {
      await protocol.stop().catch(() => undefined);
      if (this.protocol === protocol) this.protocol = undefined;
      if (this.abort === abort) this.abort = undefined;
    }
  }

  private authorized(request: http.IncomingMessage): boolean {
    const origin = request.headers.origin;
    const expectedOrigin = `http://127.0.0.1:${this.listeningPort()}`;
    return (
      request.headers["x-excph-ui-token"] === this.token &&
      (!origin || origin === expectedOrigin)
    );
  }

  private setStatus(status: UiStatus): void {
    this.status = status;
    this.publish("status", { status });
  }

  private publish(type: UiEvent["type"], detail: unknown): void {
    const event: UiEvent = {
      id: this.nextEventId++,
      type,
      timestamp: new Date().toISOString(),
      detail,
    };
    this.events.push(event);
    if (this.events.length > 500) this.events.shift();
    const payload = `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) client.write(payload);
  }

  private json(
    response: http.ServerResponse,
    status: number,
    body: unknown,
  ): void {
    const content = JSON.stringify(body);
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(content),
      "cache-control": "no-store",
    });
    response.end(content);
  }
}

const publicCase = (
  item: LiveCase,
  recentResults: ReturnType<typeof publicResult>[] = [],
) => ({
  id: item.id,
  target: item.target ?? item.oj,
  oj: item.oj,
  language: item.language,
  expected: item.expected,
  scenario: item.scenario,
  problemUrl: item.problem.url,
  notes: item.notes,
  recentResults,
});

export const selectUiCases = (
  cases: LiveCase[],
  filters: { oj?: string; language?: string; caseIds?: string[] },
): LiveCase[] => {
  const selectedIds = filters.caseIds ? new Set(filters.caseIds) : undefined;
  return cases.filter((item) => {
    if (selectedIds) return selectedIds.has(item.id);
    return (
      (!filters.oj || (item.target ?? item.oj) === filters.oj) &&
      (!filters.language || item.language === filters.language)
    );
  });
};

const publicResult = (result: CaseResult, item?: LiveCase) => {
  const oj = result.oj ?? item?.oj;
  const terminal = result.events.at(-1);
  const actualCode =
    oj && terminal ? classifyEvent(oj, terminal) : result.actualCode;
  const currentExpectationMatches =
    item && actualCode ? matchesExpected(actualCode, item.expected) : false;
  const policyReclassified =
    result.status === "failed" &&
    currentExpectationMatches &&
    /^Expected .+ but received /u.test(result.reason ?? "");
  return {
    caseId: result.caseId,
    target: result.target ?? item?.target ?? item?.oj,
    oj,
    language: result.language ?? item?.language,
    status: policyReclassified ? ("passed" as const) : result.status,
    expected: item?.expected ?? result.expected,
    scenario: result.scenario,
    actualCode,
    reason: policyReclassified ? undefined : result.reason,
    submissionId: result.submissionId,
    detailUrl: result.detailUrl,
    finishedAt: result.finishedAt,
  };
};

const legacyCodeforcesTargets = ["codeforces-problemset", "codeforces-contest"];

export const loadRecentCaseResults = (
  reportDirectory: string,
  cases: LiveCase[],
): Record<
  string,
  Array<
    ReturnType<typeof publicResult> & {
      runId: string;
      finishedAt: string;
    }
  >
> => {
  if (!fs.existsSync(reportDirectory)) return {};
  const caseById = new Map(cases.map((item) => [item.id, item]));
  for (const item of cases) {
    if (
      item.oj !== "codeforces" ||
      item.target !== "codeforces" ||
      !item.id.startsWith("codeforces-")
    )
      continue;
    const suffix = item.id.slice("codeforces-".length);
    for (const target of legacyCodeforcesTargets) {
      const alias = `${target}-${suffix}`;
      if (!caseById.has(alias)) caseById.set(alias, item);
    }
  }
  const reportFiles = [
    ...fs
      .readdirSync(reportDirectory, { withFileTypes: true })
      .filter(
        (entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".json"),
      )
      .map((entry) => path.join(reportDirectory, entry.name)),
    ...(fs.existsSync(path.join(reportDirectory, ".runs"))
      ? fs
          .readdirSync(path.join(reportDirectory, ".runs"), {
            withFileTypes: true,
          })
          .filter(
            (entry) =>
              entry.isFile() && entry.name.toLowerCase().endsWith(".json"),
          )
          .map((entry) => path.join(reportDirectory, ".runs", entry.name))
      : []),
  ];
  const reportsByRun = new Map<string, LiveReport & { finishedAt: string }>();
  for (const reportFile of reportFiles) {
    try {
      const report = JSON.parse(fs.readFileSync(reportFile, "utf8")) as Omit<
        LiveReport,
        "finishedAt"
      > & {
        finishedAt?: string;
      };
      if (
        report.schemaVersion !== 1 ||
        !report.runId ||
        !Array.isArray(report.results)
      ) {
        continue;
      }
      const finishedAt =
        report.finishedAt ??
        report.results
          .map((result) => result.finishedAt)
          .sort()
          .at(-1) ??
        report.startedAt;
      const normalized = { ...report, finishedAt };
      const previous = reportsByRun.get(report.runId);
      if (!previous || report.finishedAt) {
        reportsByRun.set(report.runId, normalized);
      }
    } catch {
      continue;
    }
  }
  const reports = [...reportsByRun.values()]
    .filter((report) => report.results.length > 0)
    .sort(
      (left, right) =>
        Date.parse(right.finishedAt) - Date.parse(left.finishedAt),
    );
  const history: Record<
    string,
    Array<
      ReturnType<typeof publicResult> & {
        runId: string;
        finishedAt: string;
      }
    >
  > = {};
  for (const report of reports) {
    for (const result of report.results) {
      const item = caseById.get(result.caseId);
      if (!item || !historicalResultMatchesCase(result, item, cases)) continue;
      const entries = (history[item.id] ??= []);
      if (entries.length >= 5) continue;
      entries.push({
        ...publicResult(result, item),
        caseId: item.id,
        target: item.target ?? item.oj,
        runId: report.runId,
        finishedAt: result.finishedAt ?? report.finishedAt,
      });
    }
  }
  return history;
};

const historicalResultMatchesCase = (
  result: CaseResult,
  item: LiveCase,
  cases: LiveCase[],
): boolean => {
  const originalTarget =
    result.target ??
    legacyCodeforcesTargets.find((target) =>
      result.caseId.startsWith(`${target}-`),
    );
  const mergedCodeforces =
    item.oj === "codeforces" &&
    item.target === "codeforces" &&
    originalTarget !== undefined &&
    legacyCodeforcesTargets.includes(originalTarget);
  // A renamed case must still prove the exact original URL route and OJ.
  if (mergedCodeforces && (!result.problem || result.oj !== "codeforces"))
    return false;
  if (result.caseId !== item.id && !mergedCodeforces) return false;
  const target = mergedCodeforces ? "codeforces" : result.target;
  const language = result.language ?? inferLegacyMatrixLanguage(item, cases);
  if (!language || language !== item.language) return false;
  if (target && target !== (item.target ?? item.oj)) return false;
  if (result.oj && result.oj !== item.oj) return false;
  if (
    result.problem &&
    (result.problem.url !== item.problem.url ||
      result.problem.id !== item.problem.id ||
      result.problem.contestId !== item.problem.contestId ||
      result.problem.index !== item.problem.index)
  )
    return false;
  if (result.scenario !== item.scenario) return false;
  return result.expected.every((value) => item.expected.includes(value));
};

const inferLegacyMatrixLanguage = (
  item: LiveCase,
  cases: LiveCase[],
): LanguageId | undefined => {
  const target = item.target ?? item.oj;
  const probePrefix = `${target}-language-`;
  if (item.id.startsWith(probePrefix)) return item.language;
  const scenarioOrder = [
    "accepted",
    "wrong_answer",
    "compilation_error",
    "time_limit",
    "runtime_error",
    "memory_limit",
    "output_limit",
    "nonzero_exit",
    "divide_by_zero",
    "interactive_idle",
  ];
  const scenarioIndex = scenarioOrder.indexOf(item.scenario ?? "");
  if (scenarioIndex < 0) return undefined;
  const targetLanguages = [
    ...new Set(
      cases
        .filter((candidate) => (candidate.target ?? candidate.oj) === target)
        .map((candidate) => candidate.language),
    ),
  ];
  const legacyLanguages = targetLanguages.filter((language) =>
    ["cpp", "python", "rust"].includes(language),
  );
  if (legacyLanguages.length === 0) return undefined;
  return legacyLanguages[scenarioIndex % legacyLanguages.length];
};

const sanitizeEvent = (event: SubmissionEvent) => ({
  jobId: event.jobId,
  sequence: event.sequence,
  state: event.state,
  verdict: event.verdict,
  score: event.score,
  submissionId: event.submissionId,
  detailUrl: event.detailUrl,
  testNumber: event.testNumber,
  testTotal: event.testTotal,
  timeMs: event.timeMs,
  memoryBytes: event.memoryBytes,
  error: event.error,
  timestamp: event.timestamp,
});

const readJson = async (
  request: http.IncomingMessage,
): Promise<Record<string, unknown>> => {
  if (!request.headers["content-type"]?.startsWith("application/json"))
    throw new Error("JSON content type is required.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 16 * 1024) throw new Error("Request body is too large.");
    chunks.push(buffer);
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Request body must be a JSON object.");
  return parsed as Record<string, unknown>;
};

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const parseArguments = (): UiServerOptions => {
  const packageRoot = path.resolve(__dirname, "..");
  let manifestPath = path.join(packageRoot, "catalog", "all-ojs-smoke.json");
  let catalogPath = path.join(packageRoot, "catalog", "ojs.json");
  let port = 27122;
  let browserTimeoutMs = 30_000;
  const values = process.argv.slice(2);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === "--") continue;
    const next = (): string => {
      const found = values[++index];
      if (!found) throw new Error(`Missing value for ${value}.`);
      return found;
    };
    if (value === "--manifest") manifestPath = path.resolve(next());
    else if (value === "--catalog") catalogPath = path.resolve(next());
    else if (value === "--port") port = Number(next());
    else if (value === "--browser-timeout-ms")
      browserTimeoutMs = Number(next());
    else throw new Error(`Unknown argument: ${value}`);
  }
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535)
    throw new Error("--port must be a valid TCP port.");
  if (!Number.isSafeInteger(browserTimeoutMs) || browserTimeoutMs <= 0)
    throw new Error("--browser-timeout-ms must be positive.");
  return { manifestPath, catalogPath, port, browserTimeoutMs };
};

if (require.main === module) {
  const ui = new LiveTestUiServer(parseArguments());
  void ui
    .start()
    .then((port) => {
      console.log(`exCPH live test UI: http://127.0.0.1:${port}`);
      console.log(
        "The page is local-only and will not open a browser automatically.",
      );
      const stop = (): void => void ui.stop().finally(() => process.exit());
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
