import type {
  BrowserDiagnostic,
  LanguageId,
  OjId,
  ProblemIdentity,
  SubmissionEvent,
} from "@cph/protocol";

export type ExpectedVerdict =
  | "AC"
  | "WA"
  | "CE"
  | "TLE"
  | "RE"
  | "MLE"
  | "OLE"
  | "PE"
  | "IE"
  | "ILE"
  | "SV"
  | "PART"
  | "PARTIAL"
  | "OVR"
  | "REJ"
  | "UKE";

export type SubmissionScenario =
  | "accepted"
  | "wrong_answer"
  | "compilation_error"
  | "time_limit"
  | "runtime_error"
  | "memory_limit"
  | "output_limit"
  | "presentation_error"
  | "interactive_idle"
  | "nonzero_exit"
  | "divide_by_zero"
  | "partial_score"
  | "internal_error"
  | "security_violation"
  | "unknown_error";

export type LiveCase = {
  id: string;
  target?: string;
  oj: OjId;
  problem: ProblemIdentity;
  language: LanguageId;
  sourceFile: string;
  expected: ExpectedVerdict[];
  scenario?: SubmissionScenario;
  timeoutMs?: number;
  submissionIntervalMs?: number;
  enabled?: boolean;
  notes?: string;
};

export type LiveCaseDefinition =
  | LiveCase
  | (Omit<LiveCase, "language" | "sourceFile"> & {
      language: "each-supported";
      sourceFiles: Partial<Record<LanguageId, string>>;
    });

export type LiveMatrixTarget = {
  id: string;
  oj: OjId;
  problem: ProblemIdentity;
  languages: LanguageId[];
  acceptedSourceFile: string;
  submissionIntervalMs?: number;
  scenarioOverrides?: Partial<
    Record<
      SubmissionScenario,
      {
        enabled?: boolean;
        problem?: ProblemIdentity;
        expected?: ExpectedVerdict[];
        sourceFile?: string;
        language?: LanguageId;
        notes?: string;
      }
    >
  >;
  notes?: string;
};

export type LiveMatrixScenario = {
  id: string;
  expected: ExpectedVerdict[];
  scenario: SubmissionScenario;
  sourceFiles: Partial<Record<LanguageId, string>>;
  notes?: string;
};

export type LiveManifest = {
  schemaVersion: 1;
  defaults?: {
    timeoutMs?: number;
    intervalMs?: number;
    maxSubmissions?: number;
  };
  cases?: LiveCaseDefinition[];
  matrix?: {
    targets: LiveMatrixTarget[];
    scenarios: LiveMatrixScenario[];
    languageProbe?: {
      expected: ExpectedVerdict[];
      scenario: SubmissionScenario;
      sourceFiles: Partial<Record<LanguageId, string>>;
      notes?: string;
    };
  };
};

export type CaseResultStatus = "passed" | "failed" | "blocked" | "skipped";

export type CaseResult = {
  caseId: string;
  target?: string;
  oj?: OjId;
  problem?: ProblemIdentity;
  language?: LanguageId;
  jobId: string;
  status: CaseResultStatus;
  expected: ExpectedVerdict[];
  scenario?: SubmissionScenario;
  actualCode?: string;
  reason?: string;
  submissionId?: string;
  detailUrl?: string;
  events: SubmissionEvent[];
  diagnostics: BrowserDiagnostic[];
  sourceHash: string;
  startedAt: string;
  finishedAt: string;
};

export type LiveReport = {
  schemaVersion: 1;
  runId: string;
  startedAt: string;
  finishedAt: string;
  manifestPath: string;
  results: CaseResult[];
};
