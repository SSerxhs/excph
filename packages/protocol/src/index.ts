export const PROTOCOL_VERSION = 1 as const;
export { detectAutomaticRcmp, outputFormatText } from './automaticChecker';
export type { AutomaticRcmpId } from './automaticChecker';
export const SUBMISSION_DEBOUNCE_MS = 500;
export const UNATTEMPTED_SUBMISSION_WINDOW_MS = 30_000;

export const isFreshSubmissionRequest = (
  createdAt: string,
  now = Date.now(),
): boolean => {
  const age = now - Date.parse(createdAt);
  return Number.isFinite(age) && age >= 0 && age < UNATTEMPTED_SUBMISSION_WINDOW_MS;
};

export const isWithinSubmissionDebounce = (
  previousAt: number,
  currentAt = Date.now(),
): boolean =>
  Number.isFinite(previousAt) &&
  currentAt >= previousAt &&
  currentAt - previousAt < SUBMISSION_DEBOUNCE_MS;

export type OjId =
  | "codeforces"
  | "nowcoder"
  | "luogu"
  | "atcoder"
  | "qoj"
  | "pta"
  | "libreoj"
  | "virtualjudge"
  | "yosupo"
  | "hdu"
  | "codechef"
  | "kattis"
  | "spoj"
  | "hydro"
  | "jisuanke";
export type ParseOjId =
  | OjId
  | "atcoder"
  | "libreoj"
  | "virtualjudge"
  | "leetcode";
export type LanguageId =
  | "cpp"
  | "python"
  | "rust"
  | "c"
  | "js"
  | "java"
  | "ruby"
  | "csharp"
  | "go"
  | "haskell";

export type LanguagePreferences = {
  cpp?: "gnu" | "clang";
  python?: "pypy" | "python";
};

export type ProblemIdentity = {
  url: string;
  id: string;
  contestId?: string;
  index?: string;
};

export type CphProblemMetadata = {
  schemaVersion: 1;
  oj: ParseOjId;
  problemId: string;
  contestId?: string;
  index?: string;
  canonicalUrl: string;
  sourceUrl: string;
  parser: string;
  parsedAt: string;
};

/** Codeforces sample line IDs, tied to the exact text that was imported. */
export type SampleLineGroups = { text: string; groups: number[] };
export type SampleGroups = {
  input?: SampleLineGroups;
  output?: SampleLineGroups;
};

export const sampleLineGroups = (
  value: unknown,
  text: string,
): SampleLineGroups | undefined => {
  if (!value || typeof value !== "object" || text.length > 65536) return;
  const candidate = value as Partial<SampleLineGroups>;
  const normalized = text.replace(/\r\n?/g, "\n");
  if (
    candidate.text !== normalized ||
    !Array.isArray(candidate.groups) ||
    candidate.groups.length > 10000 ||
    candidate.groups.length !== normalized.split("\n").length ||
    !candidate.groups.every(
      (group) => Number.isSafeInteger(group) && group >= 0 && group <= 100000,
    )
  ) return;
  return { text: normalized, groups: candidate.groups.slice() };
};

export const sampleGroupsForText = (
  value: unknown,
  input: string,
  output: string,
): SampleGroups | undefined => {
  if (!value || typeof value !== "object") return;
  const candidate = value as Partial<SampleGroups>;
  const inputGroups = sampleLineGroups(candidate.input, input);
  const outputGroups = sampleLineGroups(candidate.output, output);
  if (!inputGroups && !outputGroups) return;
  return {
    ...(inputGroups ? { input: inputGroups } : {}),
    ...(outputGroups ? { output: outputGroups } : {}),
  };
};

export type ParsedTask = {
  name: string;
  group: string;
  url: string;
  interactive: boolean;
  memoryLimit: number;
  timeLimit: number;
  tests: Array<{ input: string; output: string; sampleGroups?: SampleGroups }>;
  /** Best-effort output specification, never required to import a task. */
  outputFormat?: string;
  testType: "single" | "multiNumber" | "multiEof";
  input: { type: "stdin" } | { type: "file"; fileName: string };
  output: { type: "stdout" } | { type: "file"; fileName: string };
  languages: { java: { mainClass: string; taskClass: string } };
  batch: { id: string; size: number };
  cph: CphProblemMetadata;
};

export type CodeforcesContestReference = {
  contestId: string;
  kind: "contest" | "gym";
};

export type ContestOjId = "codeforces" | "atcoder" | "nowcoder" | "qoj";

export type ContestReference = {
  oj: ContestOjId;
  contestId: string;
  url: string;
  kind?: "contest" | "gym";
};

export const parseCodeforcesContestReference = (
  input: string,
): CodeforcesContestReference | null => {
  const value = input.trim();
  if (/^\d+$/.test(value)) return { contestId: value, kind: "contest" };
  try {
    const url = new URL(value);
    if (
      !(
        url.hostname === "codeforces.com" ||
        url.hostname.endsWith(".codeforces.com") ||
        url.hostname === "codeforces.net" ||
        url.hostname.endsWith(".codeforces.net") ||
        url.hostname === "codeforc.es"
      )
    )
      return null;
    const match = url.pathname.match(/^\/(contest|gym)\/(\d+)(?:\/|$)/i);
    return match
      ? {
          kind: match[1].toLowerCase() as "contest" | "gym",
          contestId: match[2],
        }
      : null;
  } catch {
    return null;
  }
};

export const parseContestReference = (
  input: string,
): ContestReference | null => {
  const codeforces = parseCodeforcesContestReference(input);
  if (codeforces) {
    return {
      oj: "codeforces",
      contestId: codeforces.contestId,
      kind: codeforces.kind,
      url: `https://codeforces.com/${codeforces.kind}/${codeforces.contestId}`,
    };
  }
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host === "atcoder.jp") {
    const match = url.pathname.match(/^\/contests\/([A-Za-z0-9_-]+)(?:\/|$)/i);
    if (match)
      return {
        oj: "atcoder",
        contestId: match[1],
        url: `https://atcoder.jp/contests/${match[1]}/tasks`,
      };
  }
  if (host === "ac.nowcoder.com") {
    const match = url.pathname.match(/^\/acm\/contest\/(\d+)(?:\/|$)/i);
    if (match)
      return {
        oj: "nowcoder",
        contestId: match[1],
        url: `https://ac.nowcoder.com/acm/contest/${match[1]}`,
      };
  }
  if (
    host === "qoj.ac" ||
    host.endsWith(".qoj.ac") ||
    host === "uoj.ac" ||
    host.endsWith(".uoj.ac")
  ) {
    const match = url.pathname.match(/^\/contest\/(\d+)(?:\/|$)/i);
    if (match)
      return {
        oj: "qoj",
        contestId: match[1],
        url: `${url.origin}/contest/${match[1]}`,
      };
  }
  return null;
};

export type ParsedProblemIdentity = Omit<
  CphProblemMetadata,
  "schemaVersion" | "sourceUrl" | "parser" | "parsedAt"
>;

export const identifyParseProblem = (
  input: string,
): ParsedProblemIdentity | null => {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const canonicalOrigin =
    host === "codeforces.net" ||
    host.endsWith(".codeforces.net") ||
    host === "codeforc.es"
      ? "https://codeforces.com"
      : url.origin;
  const clean = (pathname = url.pathname) => `${canonicalOrigin}${pathname}`;
  const result = (
    oj: ParseOjId,
    problemId: string,
    contestId?: string,
    index?: string,
    pathname?: string,
  ): ParsedProblemIdentity => ({
    oj,
    problemId,
    contestId,
    index,
    canonicalUrl: clean(pathname),
  });

  if (
    host === "codeforces.com" ||
    host.endsWith(".codeforces.com") ||
    host === "codeforces.net" ||
    host.endsWith(".codeforces.net") ||
    host === "codeforc.es"
  ) {
    const match = url.pathname.match(
      /^\/(?:contest|gym)\/(\d+)\/problem\/([\w-]+)|^\/problemset\/(?:problem|gymProblem)\/(\d+)\/([\w-]+)|^\/group\/[^/]+\/contest\/(\d+)\/problem\/([\w-]+)|^\/edu\/course\/[^/]+\/lesson\/[^/]+\/[^/]+\/practice\/contest\/(\d+)\/problem\/([\w-]+)/i,
    );
    if (match) {
      const contestId = match[1] ?? match[3] ?? match[5] ?? match[7];
      const index = match[2] ?? match[4] ?? match[6] ?? match[8];
      return result("codeforces", `${contestId}${index}`, contestId, index);
    }
  }
  if (host === "atcoder.jp") {
    const match = url.pathname.match(/^\/contests\/([^/]+)\/tasks\/([^/]+)/i);
    if (match) {
      const prefix = `${match[1]}_`;
      const index = match[2].toLowerCase().startsWith(prefix.toLowerCase())
        ? match[2].slice(prefix.length)
        : match[2];
      return result("atcoder", match[2], match[1], index);
    }
  }
  if (host === "www.nowcoder.com" || host === "nowcoder.com") {
    const practice = url.pathname.match(/^\/practice\/([a-f0-9]{32})\/?$/i);
    if (practice) {
      const uuid = practice[1].toLowerCase();
      return result("nowcoder", uuid, undefined, uuid, `/practice/${uuid}`);
    }
  }
  if (host === "ac.nowcoder.com") {
    const contest = url.pathname.match(/^\/acm\/contest\/(\d+)\/([^/]+)/i);
    const queryContest = url.pathname.match(/^\/acm\/contest\/(\d+)/i);
    const queryProblem = url.searchParams.get("problemId");
    if (contest)
      return result(
        "nowcoder",
        `${contest[1]}${contest[2]}`,
        contest[1],
        contest[2],
      );
    if (queryContest && queryProblem)
      return result(
        "nowcoder",
        `${queryContest[1]}${queryProblem}`,
        queryContest[1],
        queryProblem,
      );
    const problem = url.pathname.match(/^\/acm\/problem\/(?:NC)?(\d+)/i);
    if (problem) return result("nowcoder", problem[1], undefined, problem[1]);
  }
  if (host === "www.luogu.com.cn" || host === "luogu.com.cn") {
    const contest = url.pathname.match(/^\/contest\/(\d+)\/problem\/([\w-]+)/i);
    const standard = url.pathname.match(/^\/problem\/([\w-]+)/i);
    const match = contest ?? standard;
    if (match) {
      const problemId = contest ? match[2] : match[1];
      return result("luogu", problemId, contest?.[1], problemId);
    }
  }
  if (host === "www.codechef.com" || host === "codechef.com") {
    const course = url.pathname.match(
      /^\/practice\/course\/[^/]+\/([^/]+)\/(?:problems|submit)\/([^/]+)/i,
    );
    const contest = url.pathname.match(
      /^\/(?:contests\/)?([^/]+)\/(?:problems|submit)\/([^/]+)/i,
    );
    const standard = url.pathname.match(/^\/(?:problems|submit)\/([^/]+)/i);
    if (course) return result("codechef", course[2], course[1], course[2]);
    if (contest) return result("codechef", contest[2], contest[1], contest[2]);
    if (standard) return result("codechef", standard[1]);
  }
  if (host === "open.kattis.com" || host.endsWith(".kattis.com")) {
    const contest = url.pathname.match(
      /^\/contests\/([^/]+)\/problems\/([^/]+)/i,
    );
    const standard = url.pathname.match(/^\/problems\/([^/]+)/i);
    const match = contest ?? standard;
    if (match) {
      const id = contest ? match[2] : match[1];
      return result("kattis", id, contest?.[1], id);
    }
  }
  if (host === "hydro.ac") {
    const domain = url.pathname.match(/^\/d\/([^/]+)\/p\/([^/]+)/i);
    const problem = url.pathname.match(/^\/p\/([^/]+)/i);
    if (domain) return result("hydro", domain[2], domain[1], domain[2]);
    if (problem) return result("hydro", problem[1]);
  }
  if (host === "www.jisuanke.com" || host === "jisuanke.com") {
    const match = url.pathname.match(/^\/problem\/([^/]+)/i);
    if (match) return result("jisuanke", decodeURIComponent(match[1]));
  }
  if (
    host === "loj.ac" ||
    host.endsWith(".loj.ac") ||
    host === "libreoj.com" ||
    host === "www.libreoj.com"
  ) {
    const match = url.pathname.match(/^\/(?:p|problem)\/(\d+)/i);
    if (match) return result("libreoj", match[1]);
  }
  if (host === "vjudge.net" || host === "www.vjudge.net") {
    const match = url.pathname.match(/^\/problem\/([^/]+)/i);
    if (match) return result("virtualjudge", decodeURIComponent(match[1]));
  }
  if (host === "judge.yosupo.jp") {
    const match = url.pathname.match(/^\/problem\/([a-z0-9_]+)/i);
    if (match) return result("yosupo", match[1], undefined, match[1]);
  }
  if (host === "acm.hdu.edu.cn") {
    const problemId = url.searchParams.get("pid");
    const contestId = url.searchParams.get("cid") ?? undefined;
    if (
      problemId &&
      /^\d+$/.test(problemId) &&
      /\/(?:showproblem|(?:contests|diy|vip)\/contest_showproblem)\.php$/i.test(
        url.pathname,
      )
    ) {
      const pathname = contestId
        ? `${url.pathname}?cid=${encodeURIComponent(
            contestId,
          )}&pid=${encodeURIComponent(problemId)}`
        : `/showproblem.php?pid=${encodeURIComponent(problemId)}`;
      return result("hdu", problemId, contestId, problemId, pathname);
    }
  }
  if (host.endsWith("leetcode.com")) {
    const match = url.pathname.match(/^\/problems\/([^/]+)/i);
    if (match) return result("leetcode", match[1]);
  }
  if (host === "spoj.com" || host.endsWith(".spoj.com")) {
    const match = url.pathname.match(
      /^\/(?:([^/]+)\/)?(?:problems|submit)\/([^/]+)/i,
    );
    if (match) {
      const namespace = match[1]?.toUpperCase();
      const contestId =
        namespace && namespace !== "PROBLEMS" ? match[1] : undefined;
      const id = match[2].toUpperCase();
      return result("spoj", id, contestId, id);
    }
  }
  if (
    host === "qoj.ac" ||
    host.endsWith(".qoj.ac") ||
    host === "uoj.ac" ||
    host.endsWith(".uoj.ac")
  ) {
    const contest = url.pathname.match(/^\/contest\/(\d+)\/problem\/(\d+)/i);
    const standard = url.pathname.match(/^\/problem\/(\d+)/i);
    const match = contest ?? standard;
    if (match) {
      const problemId = contest ? match[2] : match[1];
      return result(
        "qoj",
        problemId,
        contest?.[1],
        problemId,
        contest
          ? `/contest/${match[1]}/problem/${problemId}`
          : `/problem/${problemId}`,
      );
    }
  }
  if (host === "pintia.cn" || host.endsWith(".pintia.cn")) {
    const set = url.pathname.match(/^\/problem-sets\/(\d+)/i)?.[1];
    const direct = url.pathname.match(
      /^\/problem-sets\/(\d+)\/(?:exam\/)?problems\/(\d+)/i,
    );
    const queryId = url.searchParams.get("problemSetProblemId");
    const problemId = direct?.[2] ?? queryId ?? undefined;
    if (set && problemId && /^\d+$/.test(problemId)) {
      return {
        oj: "pta",
        problemId,
        contestId: set,
        index: problemId,
        canonicalUrl: `https://pintia.cn/problem-sets/${set}/exam/problems/${problemId}`,
      };
    }
  }
  return null;
};

export const createCphProblemMetadata = (
  sourceUrl: string,
  parser: string,
  parsedAt = new Date().toISOString(),
): CphProblemMetadata | null => {
  const identity = identifyParseProblem(sourceUrl);
  return identity
    ? {
        schemaVersion: 1,
        ...identity,
        sourceUrl,
        parser,
        parsedAt,
      }
    : null;
};

export type SubmissionRequest = {
  protocolVersion: 1;
  jobId: string;
  oj: OjId;
  problem: ProblemIdentity;
  language: LanguageId;
  languagePreferences?: LanguagePreferences;
  sourceCode: string;
  sourceHash: string;
  createdAt: string;
};

export type SubmissionState =
  | "queued"
  | "dispatched"
  | "needs_user_action"
  | "submitted"
  | "judging"
  | "accepted"
  | "rejected"
  | "failed"
  | "cancelled"
  | "expired";

export type SubmissionError = {
  code: string;
  message: string;
  retryable: boolean;
};

export type SubmissionEvent = {
  protocolVersion: 1;
  jobId: string;
  sequence: number;
  state: SubmissionState;
  submissionId?: string;
  verdict?: string;
  score?: number;
  testNumber?: number;
  testTotal?: number;
  timeMs?: number;
  memoryBytes?: number;
  detailUrl?: string;
  error?: SubmissionError;
  timestamp: string;
};

export type SubmissionHistoryItem = {
  jobId: string;
  sequence: number;
  state: SubmissionState;
  submissionId?: string;
  verdict?: string;
  score?: number;
  testNumber?: number;
  testTotal?: number;
  timeMs?: number;
  memoryBytes?: number;
  detailUrl?: string;
  timestamp: string;
  oj: OjId;
  problem: ProblemIdentity;
  language: LanguageId;
};

export type LanguageOption = { value: string; label: string };

export type BrowserDiagnosticEntry = {
  timestamp: string;
  stage: string;
  detail?: string;
};

export type BrowserJobDiagnostic = {
  jobId: string;
  oj: OjId;
  problemId: string;
  tabId?: number;
  attemptedAt?: string;
  lastState?: SubmissionState;
  lastSequence?: number;
  lastSubmissionId?: string;
  trackingDiagnostic?: string;
  diagnosticTimeline?: BrowserDiagnosticEntry[];
  lastError?: {
    code: string;
    message: string;
    retryable: boolean;
  };
};

export type BrowserDiagnostic = {
  browserVersion: string;
  timestamp: string;
  jobs: BrowserJobDiagnostic[];
  parse?: {
    state: "started" | "page_ready" | "pdf_loading" | "completed" | "failed";
    page?: string;
    testCount?: number;
    message?: string;
    timestamp: string;
  };
};

export type ClientMessage =
  | { type: "hello"; protocolVersion: 1; lastSequences: Record<string, number> }
  | {
      type: "resume";
      protocolVersion: 1;
      jobs: Array<{ request: SubmissionRequest; events: SubmissionEvent[] }>;
    }
  | { type: "ack"; protocolVersion: 1; jobId: string }
  | { type: "stop_tracking"; protocolVersion: 1; jobId: string }
  | {
      type: "commit_check";
      protocolVersion: 1;
      jobId: string;
      nonce: string;
    }
  | { type: "event"; protocolVersion: 1; event: SubmissionEvent }
  | {
      type: "parse_result";
      protocolVersion: 1;
      requestId: string;
      ok: boolean;
      task?: ParsedTask;
      error?: string;
    }
  | {
      type: "codeforces_contest_result";
      protocolVersion: 1;
      requestId: string;
      ok: boolean;
      tasks?: ParsedTask[];
      error?: string;
    }
  | {
      type: "contest_result";
      protocolVersion: 1;
      requestId: string;
      ok: boolean;
      tasks?: ParsedTask[];
      error?: string;
    }
  | { type: "pong"; protocolVersion: 1; sentAt: string }
  | {
      type: "diagnostic";
      protocolVersion: 1;
      diagnostic: BrowserDiagnostic;
    };

export type ServerMessage =
  | { type: "hello"; protocolVersion: 1; connected: true }
  | {
      type: "event_ack";
      protocolVersion: 1;
      jobId: string;
      sequence: number;
    }
  | { type: "submit_request"; protocolVersion: 1; request: SubmissionRequest }
  | {
      type: "stop_tracking";
      protocolVersion: 1;
      jobId: string;
      submissionId: string;
    }
  | { type: "cancel"; protocolVersion: 1; jobId: string }
  | {
      type: "commit_check_result";
      protocolVersion: 1;
      jobId: string;
      nonce: string;
      ok: boolean;
    }
  | { type: "parse_request"; protocolVersion: 1; requestId: string }
  | {
      type: "codeforces_contest_request";
      protocolVersion: 1;
      requestId: string;
      contest: CodeforcesContestReference;
    }
  | {
      type: "contest_request";
      protocolVersion: 1;
      requestId: string;
      contest: ContestReference;
    }
  | { type: "ping"; protocolVersion: 1; sentAt: string };

export const isParsedTask = (value: unknown): value is ParsedTask => {
  if (!value || typeof value !== "object") return false;
  const task = value as Partial<ParsedTask>;
  const identity =
    typeof task.url === "string" ? identifyParseProblem(task.url) : null;
  const sourceIdentity =
    typeof task.cph?.sourceUrl === "string"
      ? identifyParseProblem(task.cph.sourceUrl)
      : null;
  return (
    typeof task.name === "string" &&
    task.name.trim().length > 0 &&
    typeof task.group === "string" &&
    typeof task.url === "string" &&
    identity !== null &&
    typeof task.interactive === "boolean" &&
    typeof task.timeLimit === "number" &&
    Number.isFinite(task.timeLimit) &&
    task.timeLimit > 0 &&
    typeof task.memoryLimit === "number" &&
    Number.isFinite(task.memoryLimit) &&
    task.memoryLimit > 0 &&
    Array.isArray(task.tests) &&
    task.tests.length > 0 &&
    task.tests.every(
      (test) =>
        test &&
        typeof test.input === "string" &&
        typeof test.output === "string",
    ) &&
    task.cph?.schemaVersion === 1 &&
    typeof task.cph.parser === "string" &&
    task.cph.parser.startsWith("cph-browser/") &&
    sourceIdentity !== null &&
    task.cph.oj === identity.oj &&
    task.cph.problemId === identity.problemId &&
    task.cph.contestId === identity.contestId &&
    task.cph.index === identity.index &&
    task.cph.canonicalUrl === identity.canonicalUrl &&
    sourceIdentity.oj === identity.oj &&
    sourceIdentity.problemId === identity.problemId &&
    !Number.isNaN(Date.parse(task.cph.parsedAt))
  );
};

const terminalStates = new Set<SubmissionState>([
  "accepted",
  "rejected",
  "failed",
  "cancelled",
  "expired",
]);

export const isTerminalState = (state: SubmissionState): boolean =>
  terminalStates.has(state);

const transitions: Record<SubmissionState, ReadonlySet<SubmissionState>> = {
  queued: new Set(["dispatched", "cancelled", "expired", "failed"]),
  dispatched: new Set([
    "needs_user_action",
    "submitted",
    "cancelled",
    "expired",
    "failed",
  ]),
  needs_user_action: new Set([
    "dispatched",
    "submitted",
    "cancelled",
    "expired",
    "failed",
  ]),
  submitted: new Set(["judging", "accepted", "rejected", "failed"]),
  judging: new Set(["judging", "accepted", "rejected", "failed"]),
  accepted: new Set(),
  rejected: new Set(),
  failed: new Set(),
  cancelled: new Set(),
  expired: new Set(),
};

export const canTransition = (
  from: SubmissionState,
  to: SubmissionState,
): boolean => from === to || transitions[from].has(to);

export const languageFromFileName = (fileName: string): LanguageId | null => {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "cpp" || ext === "cc" || ext === "cxx") return "cpp";
  if (ext === "py") return "python";
  if (ext === "rs") return "rust";
  if (ext === "c") return "c";
  if (ext === "js" || ext === "mjs" || ext === "cjs") return "js";
  if (ext === "java") return "java";
  if (ext === "rb") return "ruby";
  if (ext === "cs") return "csharp";
  if (ext === "go") return "go";
  if (ext === "hs" || ext === "lhs") return "haskell";
  return null;
};

export const identifyProblem = (
  input: string,
): { oj: OjId; problem: ProblemIdentity } | null => {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (host === "codeforces.com" || host.endsWith(".codeforces.com")) {
    const contestMatch = url.pathname.match(
      /^\/(?:contest|gym)\/(\d+)\/problem\/([\w-]+)/i,
    );
    const problemsetMatch = url.pathname.match(
      /^\/problemset\/(?:problem|gymProblem|submit)\/(\d+)\/([\w-]+)/i,
    );
    const match = contestMatch ?? problemsetMatch;
    if (match) {
      const contestId = match[1];
      const index = match[2];
      return {
        oj: "codeforces",
        problem: {
          url: url.href,
          id: `${contestId}${index}`,
          contestId,
          index,
        },
      };
    }
    return null;
  }

  if (host === "luogu.com.cn" || host === "www.luogu.com.cn") {
    const standard = url.pathname.match(/^\/problem\/([\w-]+)/i);
    const contest = url.pathname.match(/^\/contest\/(\d+)\/problem\/([\w-]+)/i);
    const match = contest ?? standard;
    if (!match) return null;
    const id = contest ? match[2] : match[1];
    return {
      oj: "luogu",
      problem: {
        url: url.href,
        id,
        contestId: contest ? match[1] : undefined,
        index: id,
      },
    };
  }
  if (host === "www.nowcoder.com" || host === "nowcoder.com") {
    const practice = url.pathname.match(/^\/practice\/([a-f0-9]{32})\/?$/i);
    if (practice) {
      const uuid = practice[1].toLowerCase();
      return {
        oj: "nowcoder",
        problem: {
          url: `https://www.nowcoder.com/practice/${uuid}`,
          id: uuid,
          index: uuid,
        },
      };
    }
  }
  if (host === "ac.nowcoder.com") {
    const contestProblem = url.searchParams.get("problemId");
    const contestRoot = url.pathname.match(/^\/acm\/contest\/(\d+)\/?$/i);
    if (contestRoot && contestProblem) {
      return {
        oj: "nowcoder",
        problem: {
          url: url.href,
          id: `${contestRoot[1]}${contestProblem}`,
          contestId: contestRoot[1],
          index: contestProblem,
        },
      };
    }
    const contest = url.pathname.match(
      /^\/acm\/contest\/(\d+)\/([A-Za-z0-9_-]+)/i,
    );
    if (contest) {
      const contestId = contest[1];
      const index = contest[2];
      return {
        oj: "nowcoder",
        problem: {
          url: url.href,
          id: `${contestId}${index}`,
          contestId,
          index,
        },
      };
    }
    const problem = url.pathname.match(/^\/acm\/problem\/(?:NC)?(\d+)/i);
    if (problem) {
      return {
        oj: "nowcoder",
        problem: {
          url: url.href,
          id: problem[1],
          index: problem[1],
        },
      };
    }
  }
  if (host === "atcoder.jp") {
    const match = url.pathname.match(/^\/contests\/([^/]+)\/tasks\/([^/]+)/i);
    if (match) {
      const prefix = `${match[1]}_`;
      const index = match[2].toLowerCase().startsWith(prefix.toLowerCase())
        ? match[2].slice(prefix.length)
        : match[2];
      return {
        oj: "atcoder",
        problem: {
          url: url.href,
          id: match[2],
          contestId: match[1],
          index,
        },
      };
    }
  }
  if (host === "www.codechef.com" || host === "codechef.com") {
    const course = url.pathname.match(
      /^\/practice\/course\/[^/]+\/([^/]+)\/(?:problems|submit)\/([^/]+)/i,
    );
    const contest = url.pathname.match(
      /^\/(?:contests\/)?([^/]+)\/(?:problems|submit)\/([^/]+)/i,
    );
    const standard = url.pathname.match(/^\/(?:problems|submit)\/([^/]+)/i);
    const match = course ?? contest ?? standard;
    if (match) {
      const id = (course || contest ? match[2] : match[1]).toUpperCase();
      return {
        oj: "codechef",
        problem: {
          url: url.href,
          id,
          contestId: course?.[1] ?? contest?.[1],
          index: id,
        },
      };
    }
  }
  if (
    host === "loj.ac" ||
    host.endsWith(".loj.ac") ||
    host === "libreoj.com" ||
    host === "www.libreoj.com"
  ) {
    const match = url.pathname.match(/^\/(?:p|problem)\/(\d+)/i);
    if (match) {
      return {
        oj: "libreoj",
        problem: {
          url: url.href,
          id: match[1],
          index: match[1],
        },
      };
    }
  }
  if (host === "vjudge.net" || host === "www.vjudge.net") {
    const match = url.pathname.match(/^\/problem\/([^/?#]+)/i);
    if (match && match[1].includes("-")) {
      const id = decodeURIComponent(match[1]);
      return {
        oj: "virtualjudge",
        problem: { url: url.href, id, index: id },
      };
    }
  }
  if (host === "judge.yosupo.jp") {
    const match = url.pathname.match(/^\/problem\/([a-z0-9_]+)/i);
    if (match) {
      return {
        oj: "yosupo",
        problem: {
          url: url.href,
          id: match[1],
          index: match[1],
        },
      };
    }
  }
  if (host === "open.kattis.com" || host.endsWith(".kattis.com")) {
    const contest = url.pathname.match(
      /^\/contests\/([^/]+)\/problems\/([^/]+)/i,
    );
    const standard = url.pathname.match(/^\/problems\/([^/]+)/i);
    const match = contest ?? standard;
    if (match) {
      const id = contest ? match[2] : match[1];
      return {
        oj: "kattis",
        problem: {
          url: url.href,
          id,
          contestId: contest?.[1],
          index: id,
        },
      };
    }
  }
  if (host === "spoj.com" || host.endsWith(".spoj.com")) {
    const match = url.pathname.match(
      /^\/(?:([^/]+)\/)?(?:problems|submit)\/([^/]+)/i,
    );
    if (match) {
      const namespace = match[1]?.toUpperCase();
      const contestId =
        namespace && namespace !== "PROBLEMS" ? match[1] : undefined;
      const id = match[2].toUpperCase();
      return {
        oj: "spoj",
        problem: {
          url: url.href,
          id,
          contestId,
          index: id,
        },
      };
    }
  }
  if (host === "hydro.ac") {
    const domain = url.pathname.match(/^\/d\/([^/]+)\/p\/([^/]+)/i);
    const problem = url.pathname.match(/^\/p\/([^/]+)/i);
    const match = domain ?? problem;
    if (match) {
      const id = domain ? match[2] : match[1];
      return {
        oj: "hydro",
        problem: {
          url: url.href,
          id,
          contestId: domain?.[1],
          index: id,
        },
      };
    }
  }
  if (host === "www.jisuanke.com" || host === "jisuanke.com") {
    const match = url.pathname.match(/^\/problem\/([^/]+)/i);
    if (match) {
      const id = decodeURIComponent(match[1]);
      return {
        oj: "jisuanke",
        problem: { url: url.href, id, index: id },
      };
    }
  }
  if (host === "acm.hdu.edu.cn") {
    const problemId = url.searchParams.get("pid");
    const contestId = url.searchParams.get("cid") ?? undefined;
    if (
      problemId &&
      /^\d+$/.test(problemId) &&
      /\/(?:showproblem|(?:contests|diy|vip)\/contest_showproblem)\.php$/i.test(
        url.pathname,
      )
    ) {
      return {
        oj: "hdu",
        problem: {
          url: url.href,
          id: problemId,
          contestId,
          index: problemId,
        },
      };
    }
  }
  if (
    host === "qoj.ac" ||
    host.endsWith(".qoj.ac") ||
    host === "uoj.ac" ||
    host.endsWith(".uoj.ac")
  ) {
    const contest = url.pathname.match(/^\/contest\/(\d+)\/problem\/(\d+)/i);
    const standard = url.pathname.match(/^\/problem\/(\d+)/i);
    const match = contest ?? standard;
    if (match) {
      const id = contest ? match[2] : match[1];
      return {
        oj: "qoj",
        problem: {
          url: url.href,
          id,
          contestId: contest?.[1],
          index: id,
        },
      };
    }
  }
  if (host === "pintia.cn" || host.endsWith(".pintia.cn")) {
    const set = url.pathname.match(/^\/problem-sets\/(\d+)/i)?.[1];
    const direct = url.pathname.match(
      /^\/problem-sets\/(\d+)\/(?:exam\/)?problems\/(\d+)/i,
    );
    const queryId = url.searchParams.get("problemSetProblemId");
    const problemId = direct?.[2] ?? queryId ?? undefined;
    if (set && problemId && /^\d+$/.test(problemId)) {
      return {
        oj: "pta",
        problem: {
          url: url.href,
          id: problemId,
          contestId: set,
          index: problemId,
        },
      };
    }
  }
  return null;
};

const scoreLanguage = (
  language: LanguageId,
  raw: string,
  preferences: LanguagePreferences,
): number => {
  const text = raw.toLowerCase();
  if (language === "cpp") {
    if (!/(gnu\+\+|c\+\+|g\+\+|cpp)/.test(text)) return -1;
    const standard = text.match(
      /(?:gnu\+\+|g\+\+|c\+\+|cpp)\s*(98|03|11|14|17|20|23)\b/,
    )?.[1];
    const standardRank: Record<string, number> = {
      "98": 1,
      "03": 2,
      "11": 3,
      "14": 4,
      "17": 5,
      "20": 6,
      "23": 7,
    };
    const family = /clang/.test(text)
      ? "clang"
      : /gnu|gcc|g\+\+/.test(text)
        ? "gnu"
        : "other";
    const preferredFamily = preferences.cpp ?? "gnu";
    const familyRank =
      family === preferredFamily ? 3 : family === "other" ? 1 : 2;
    return familyRank * 1000 + (standardRank[standard ?? ""] ?? 0) * 10;
  }
  if (language === "python") {
    if (!/(python|pypy)/.test(text) || /python\s*2|pypy\s*2/.test(text)) {
      return -1;
    }
    const version = text.match(/(?:python|pypy)\s*(\d+)(?:\.(\d+))?/);
    const numericVersion =
      Number(version?.[1] ?? 0) * 100 + Number(version?.[2] ?? 0);
    const family = /pypy/.test(text) ? "pypy" : "python";
    const preferredFamily = preferences.python ?? "pypy";
    return (family === preferredFamily ? 3000 : 2000) + numericVersion;
  }
  if (language === "rust") {
    if (!/rust/.test(text)) return -1;
    const compiler = text.match(/rust(?:c)?\s*(\d+)\.(\d+)/);
    const compilerVersion =
      Number(compiler?.[1] ?? 0) * 100 + Number(compiler?.[2] ?? 0);
    if (/stable/.test(text)) return 5000 + compilerVersion;
    if (/2024/.test(text)) return 4000 + compilerVersion;
    if (/2021/.test(text)) return 3000 + compilerVersion;
    if (/nightly|beta/.test(text)) return 1000 + compilerVersion;
    return 2000 + compilerVersion;
  }
  if (language === "c") {
    if (
      !(
        /^\s*c\s*$/.test(text) ||
        /(^|[^a-z])(gnu\s*c|gcc|clang\s*c|c\s*(89|90|99|11|17|18|23))([^a-z]|$)/.test(
          text,
        )
      ) ||
      /c\+\+|g\+\+|cpp/.test(text)
    ) {
      return -1;
    }
    const standard = text.match(/\bc\s*(89|90|99|11|17|18|23)\b/)?.[1];
    return Number(standard ?? 0) * 10 + (/gnu|gcc/.test(text) ? 2 : 1);
  }
  if (language === "js") {
    if (!/(javascript|node\.?js|node js|ecmascript)/.test(text)) return -1;
    const version = text.match(/(?:node\.?js|node js)\s*(\d+)/)?.[1];
    return 1000 + Number(version ?? 0);
  }
  if (language === "java") {
    if (!/(^|[^a-z])java([^a-z]|$)/.test(text) || /javascript/.test(text))
      return -1;
    const version = text.match(/java\s*(\d+)/)?.[1];
    return 1000 + Number(version ?? 0);
  }
  if (language === "ruby") {
    if (!/ruby/.test(text)) return -1;
    const version = text.match(/ruby\s*(\d+)(?:\.(\d+))?/) ?? [];
    return 1000 + Number(version[1] ?? 0) * 100 + Number(version[2] ?? 0);
  }
  if (language === "csharp") {
    if (!/(c#|c sharp|csharp|\.net|mono)/.test(text)) return -1;
    const version = text.match(/(?:c#|\.net|mono)\s*(\d+)/)?.[1];
    return 1000 + Number(version ?? 0);
  }
  if (language === "go") {
    if (!/(^|[^a-z])(go|golang)([^a-z]|$)/.test(text)) return -1;
    const version = text.match(/(?:go|golang)\s*(\d+)(?:\.(\d+))?/) ?? [];
    return 1000 + Number(version[1] ?? 0) * 100 + Number(version[2] ?? 0);
  }
  if (language === "haskell") {
    if (!/(haskell|ghc)/.test(text)) return -1;
    const version = text.match(/(?:haskell|ghc)\s*(\d+)(?:\.(\d+))?/) ?? [];
    return 1000 + Number(version[1] ?? 0) * 100 + Number(version[2] ?? 0);
  }
  return -1;
};

export const selectLanguageOption = (
  language: LanguageId,
  options: LanguageOption[],
  preferences: LanguagePreferences = {},
): LanguageOption | undefined =>
  options
    .map((option, index) => ({
      option,
      index,
      score: scoreLanguage(language, option.label, preferences),
    }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)[0]?.option;

export const normalizeVerdict = (
  verdict?: string,
): "judging" | "accepted" | "rejected" => {
  const value = (verdict ?? "").trim().toUpperCase();
  if (
    !value ||
    /QUEUE|QUEUING|RUNNING|TESTING|JUDGING|WAITING|PENDING|COMPILING|等待评测|正在评测|评测中|^(WJ|WR)$/.test(
      value,
    )
  ) {
    return "judging";
  }
  if (/^(OK|AC|ACCEPTED|PRETESTS?[\s_-]+PASSED|答案正确|100(?:\.0+)?(?:\s*[✓✔])?)$/.test(value)) {
    return "accepted";
  }
  return "rejected";
};

/** One verdict renderer shared by the Chrome notification and VS Code view. */
export const submissionStatusCode = (
  item: Pick<SubmissionEvent, "state" | "verdict" | "score"> & {
    oj?: OjId;
  },
): string => {
  const raw = item.verdict?.trim();
  const verdict = raw?.toUpperCase().replace(/[\s-]+/g, "_");
  if (item.state === "accepted" || /^PRETESTS?_PASSED$/.test(verdict ?? ""))
    return "AC";
  if (item.state === "rejected") {
    if (/^(?:WA|CE|TLE|MLE|RE|OLE|PE|IE|ILE|SV)$/.test(verdict ?? ""))
      return verdict!;
    if (/答案错误|格式错误/.test(verdict ?? "")) return "WA";
    if (/^WRONG_?ANSWER$/.test(verdict ?? "")) return "WA";
    if (/编译错误/.test(verdict ?? "")) return "CE";
    if (/^(?:COMPILE|COMPILATION)_ERROR$/.test(verdict ?? "")) return "CE";
    if (verdict === "TL") return "TLE";
    if (verdict === "ML") return "MLE";
    if (/运行超时|超时/.test(verdict ?? "")) return "TLE";
    if (/内存超限/.test(verdict ?? "")) return "MLE";
    if (/输出超限/.test(verdict ?? "")) return "OLE";
    if (/部分正确/.test(verdict ?? "")) return "PART";
    if (/已被覆盖/.test(verdict ?? "")) return "OVR";
    if (/内部错误/.test(verdict ?? "")) return "IE";
    if (
      /多种错误|非零返回|段错误|浮点错误|运行时错误|运行错误/.test(
        verdict ?? "",
      )
    )
      return "RE";
    if (verdict?.includes("WRONG_ANSWER")) return "WA";
    if (verdict?.includes("TIME_LIMIT")) return "TLE";
    if (verdict?.includes("MEMORY_LIMIT")) return "MLE";
    if (verdict?.includes("COMPILATION_ERROR")) return "CE";
    if (verdict?.includes("RUNTIME_ERROR")) return "RE";
    if (verdict?.includes("NON_ZERO_EXIT_CODE")) return "RE";
    if (verdict?.includes("OUTPUT_LIMIT")) return "OLE";
    if (verdict?.includes("IDLENESS_LIMIT")) return "ILE";
    if (verdict?.includes("PRESENTATION_ERROR")) return "PE";
    if (verdict?.includes("SECURITY_VIOLATED")) return "SV";
    if (verdict?.includes("PARTIAL")) return "PARTIAL";
    if (/^(?:REJ|REJECT|REJECTED|拒绝|未通过)$/.test(verdict ?? ""))
      return "REJ";
    if (item.oj === "qoj" && /^\d+(?:\.\d+)?(?:_[✓✔])?$/.test(verdict ?? ""))
      return "REJ";
    return "UKE";
  }
  if (/等待评测|正在评测|评测中/.test(verdict ?? "")) return "WJ";
  const labels: Record<SubmissionState, string> = {
    queued: "QUEUE",
    dispatched: "SUBMIT",
    needs_user_action: "ACTION",
    submitted: "JUDGING",
    judging: "JUDGING",
    accepted: "AC",
    rejected: "UKE",
    failed: "ERR",
    cancelled: "CANCEL",
    expired: "EXPIRED",
  };
  return labels[item.state];
};

export const parseResourceBytes = (text: string): number | undefined => {
  const match = text.replace(/,/g, "").match(/([\d.]+)\s*(KB|KiB|MB|MiB|B)/i);
  if (!match) return undefined;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === "b") return value;
  if (unit === "kb" || unit === "kib") return Math.round(value * 1024);
  return Math.round(value * 1024 * 1024);
};

export const parseResourceMilliseconds = (text: string): number | undefined => {
  const match = text.match(/([\d.]+)\s*(ms|s)/i);
  if (!match) return undefined;
  const value = Number(match[1]);
  return match[2].toLowerCase() === "s" ? Math.round(value * 1000) : value;
};

export const isSubmissionEvent = (value: unknown): value is SubmissionEvent => {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<SubmissionEvent>;
  return (
    event.protocolVersion === PROTOCOL_VERSION &&
    typeof event.jobId === "string" &&
    typeof event.sequence === "number" &&
    typeof event.state === "string" &&
    Object.prototype.hasOwnProperty.call(transitions, event.state) &&
    Number.isSafeInteger(event.sequence) &&
    event.sequence >= 0 &&
    typeof event.timestamp === "string"
  );
};
