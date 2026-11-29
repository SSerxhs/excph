/* eslint no-var: off */
import * as vscode from 'vscode';
import type { SubmissionEvent, SubmissionHistoryItem, SampleGroups, AutomaticRcmpId } from '@cph/protocol';
import type { BuiltinCheckerId } from './builtinCheckers';

/** Valid name for a VS Code preference section for the extension */
export type prefSection =
    | 'general.saveLocation'
    | 'general.defaultLanguages'
    | 'general.defaultOnlineJudge'
    | 'general.timeOut'
    | 'general.hideStderrorWhenCompiledOK'
    | 'general.ignoreSTDERROR'
    | 'general.includeProblemIndex'
    | 'general.problemIndexCase'
    | 'general.codeforcesProblemIndexCase'
    | 'general.atCoderProblemIndexCase'
    | 'general.luoguProblemIndexCase'
    | 'general.otherProblemIndexCase'
    | 'general.wordRegex'
    | 'general.codeforcesFileNameStyle'
    | 'general.useShortLuoguName'
    | 'general.atCoderFileNameStyle'
    | 'general.codeforcesFileNameParts'
    | 'general.atCoderFileNameParts'
    | 'general.luoguFileNameParts'
    | 'general.otherFileNameParts'
    | 'submission.pythonRuntimePreference'
    | 'submission.cppCompilerPreference'
    | 'language.c.Args'
    | 'language.c.Command'
    | 'language.c.OutputArg'
    | 'language.cpp.Args'
    | 'language.cpp.Command'
    | 'language.cpp.OutputArg'
    | 'language.csharp.Args'
    | 'language.csharp.Command'
    | 'language.go.Args'
    | 'language.go.Command'
    | 'language.rust.Args'
    | 'language.rust.Command'
    | 'language.java.Args'
    | 'language.java.Command'
    | 'language.js.Args'
    | 'language.js.Command'
    | 'language.python.Args'
    | 'language.python.Command'
    | 'language.ruby.Args'
    | 'language.ruby.Command'
    | 'language.haskell.Args'
    | 'language.haskell.Command'
    | 'general.doTemplateFileVariableReplacement'
    | 'general.outputLayout';

export type Language = {
    name: LangNames;
    compiler: string;
    args: string[];
    skipCompile: boolean;
};

export type RunProfile = number;

export type LangNames =
    | 'python'
    | 'ruby'
    | 'c'
    | 'cpp'
    | 'cc'
    | 'cxx'
    | 'rust'
    | 'java'
    | 'js'
    | 'go'
    | 'hs'
    | 'csharp';

export type TestCase = {
    input: string;
    output: string;
    id: number;
    /** Persist both fields as files instead of embedding them in .prob. */
    storage?: 'inline' | 'file';
    /** Runtime cache paths; file-backed cases keep input/output text empty. */
    inputFile?: string;
    outputFile?: string;
    sampleGroups?: SampleGroups;
};

export type Problem = {
    name: string;
    url: string;
    interactive: boolean;
    memoryLimit: number;
    timeLimit: number;
    /** Per-problem local timeout; absent means follow the extension setting. */
    localTimeLimitMs?: number;
    group: string;
    tests: TestCase[];
    srcPath: string;
    /** Original basename stem when Java requires a different source filename. */
    languageSourceStem?: string;
    /** Changes after a native testcase import to reject queued old view writes. */
    importRevision?: string;
    local?: boolean;
    customCheckerPath?: string;
    outputFormat?: string;
    /** Set only on import; selecting any checker manually clears this hint. */
    automaticChecker?: { id: AutomaticRcmpId; noticeKey: string };
    checkerManuallySelected?: boolean;
    cph?: {
        schemaVersion: 1;
        oj:
            | 'codeforces'
            | 'nowcoder'
            | 'luogu'
            | 'atcoder'
            | 'codechef'
            | 'kattis'
            | 'hydro'
            | 'jisuanke'
            | 'libreoj'
            | 'virtualjudge'
            | 'yosupo'
            | 'hdu'
            | 'leetcode'
            | 'spoj'
            | 'qoj'
            | 'pta';
        problemId: string;
        contestId?: string;
        index?: string;
        canonicalUrl: string;
        sourceUrl: string;
        parser: string;
        parsedAt: string;
    };
    batch?: { id: string; size: number };
    testType?: 'single' | 'multiNumber' | 'multiEof';
    input?: { type: 'stdin' } | { type: 'file'; fileName: string };
    output?: { type: 'stdout' } | { type: 'file'; fileName: string };
    languages?: { java?: { mainClass: string; taskClass: string } };
};

export type Case = {
    id: number;
    result: RunResult | null;
    stale?: boolean;
    sourceModified?: boolean;
    lastOutput?: string;
    lastOutputFile?: string;
    testcase: TestCase;
};

export type ProblemJudgeView = {
    cases: Case[];
    selectedId?: number;
    settings?: string;
};

export type Run = {
    stdout: string;
    /** File-backed output survives compilation cleanup; stdout stays empty. */
    stdoutFile?: string;
    stderr: string;
    /** Nonempty stderr can be noted without retaining or decoding its body. */
    stderrPresent?: boolean;
    code: number | null;
    signal: string | null;
    time: number;
    timeOut: boolean;
    outputLimitExceeded?: boolean;
    peakMemoryBytes?: number;
    cancelled?: boolean;
    error?: string;
    exitDescription?: string;
};

export type CustomCheckerRun = {
    command: string;
} & Run;

export type DiffLine = {
    lineNumber: number;
    expected: string | null;
    received: string | null;
    type: 'match' | 'changed' | 'missing' | 'extra';
};

export type TokenDiff = {
    token: string;
    status: 'match' | 'extra' | 'missing';
};

export type DiffResult = {
    isMatch: boolean;
    lines: DiffLine[];
    summary: string;
    tokenDiff: TokenDiff[];
};

export type RunResult = {
    pass: boolean | null;
    id: number;
    diff?: DiffResult;
    checkerRun?: CustomCheckerRun;
    checkerError?: string;
    checkerVerdict?: 'ERR';
    runtimeError?: boolean;
    stderrWarning?: boolean;
    expectedOutput?: string;
    checkerId?: BuiltinCheckerId;
    /** Short checker location only; never testcase contents or report excerpts. */
    failureLocation?: string;
} & Run;

export type LocalRunState =
    | { phase: 'idle' }
    | {
          runId: string;
          srcPath: string;
          phase: 'compiling' | 'running' | 'checking' | 'cancelling';
          caseId?: number;
          pendingCaseIds?: number[];
          runProfile?: RunProfile;
      };

export type WebviewMessageCommon = {
    problem: Problem;
};

export type RunSingleCommand = {
    command: 'run-single-and-save';
    id: number;
    runProfile?: RunProfile;
} & WebviewMessageCommon;

export type RunAllCommand = {
    command: 'run-all-and-save';
    runProfile?: RunProfile;
} & WebviewMessageCommon;

export type OnlineJudgeEnv = {
    command: 'online-judge-env';
    value: string;
};

export type KillRunningCommand = {
    command: 'kill-running';
} & WebviewMessageCommon;

export type SaveCommand = {
    command: 'save';
} & WebviewMessageCommon;

export type DeleteTcsCommand = {
    command: 'delete-tcs';
} & WebviewMessageCommon;

export type SubmitCf = {
    command: 'submitCf';
} & WebviewMessageCommon;

export type SubmitSolution = {
    command: 'submitSolution';
} & WebviewMessageCommon;
export type ParseTask = {
    command: 'parseTask';
};
export type CancelSubmission = {
    command: 'cancelSubmission';
    jobId?: string;
};

export type DeleteSubmissionHistory = {
    command: 'deleteSubmissionHistory';
    jobId: string;
};

export type SubmitKattis = {
    command: 'submitKattis';
} & WebviewMessageCommon;

export type GetInitialProblem = {
    command: 'get-initial-problem';
};

export type GetSubmissionSnapshot = {
    command: 'get-submission-snapshot';
};

export type CreateLocalProblem = {
    command: 'create-local-problem';
};

export type OpenUrl = {
    command: 'url';
    url: string;
};

export type OpenSettings = {
    command: 'open-settings';
};

export type OpenFile = {
    command: 'open-file';
    path: string;
};

export type WebviewToVSEvent =
    | { command: 'discard-output-files'; paths: string[] }
    | { command: 'import-testcase-files'; problem: Problem }
    | { command: 'switch-problem-language'; problem: Problem }
    | { command: 'set-output-layout'; value: 'sideBySide' | 'stacked' }
    | { command: 'get-local-run-state' }
    | { command: 'cancel-local-run'; runId: string }
    | RunAllCommand
    | GetInitialProblem
    | GetSubmissionSnapshot
    | CreateLocalProblem
    | RunSingleCommand
    | KillRunningCommand
    | SaveCommand
    | DeleteTcsCommand
    | SubmitCf
    | SubmitSolution
    | ParseTask
    | CancelSubmission
    | DeleteSubmissionHistory
    | OnlineJudgeEnv
    | SubmitKattis
    | OpenUrl
    | OpenSettings
    | OpenFile;

export type RunningCommand = {
    command: 'running';
    id: number;
    runId: string;
} & WebviewMessageCommon;

export type CheckingCommand = {
    command: 'checking';
    id: number;
    runId: string;
} & WebviewMessageCommon;

export type NotRunningCommand = {
    command: 'not-running';
};

export type ResultCommand = {
    command: 'run-single-result';
    result: RunResult;
    runId: string;
} & WebviewMessageCommon;

export type CompilingStartCommand = {
    command: 'compiling-start';
};

export type CompilingStopCommand = {
    command: 'compiling-stop';
    success: boolean;
    runId: string;
    srcPath: string;
};

export type RunAllInWebViewCommand = {
    command: 'run-all';
};

export type WaitingForSubmitCommand = {
    command: 'waiting-for-submit';
};

export type SubmitFinishedCommand = {
    command: 'submit-finished';
};
export type SubmissionStatusCommand = {
    command: 'submission-status';
    event: SubmissionEvent;
    history: SubmissionHistoryItem[];
};
export type SubmissionSnapshotCommand = {
    command: 'submission-snapshot';
    paired: boolean;
    connected: boolean;
    history: SubmissionHistoryItem[];
};
export type SubmissionConnectionCommand = {
    command: 'submission-connection';
    paired: boolean;
    connected: boolean;
};

export type NewProblemCommand = {
    command: 'new-problem';
    problem: Problem | undefined;
    onlineJudgeEnv?: boolean;
};

export type RemoteMessageCommand = {
    command: 'remote-message';
    message: string;
};

export type UpdateOnlineJudgeEnvCommand = {
    command: 'update-online-judge-env';
    value: boolean;
};

export type VSToWebViewMessage =
    | { command: 'local-run-state'; state: LocalRunState }
    | { command: 'source-changed'; srcPath: string }
    | { command: 'output-view-settings'; settings: OutputViewSettings }
    | ResultCommand
    | RunningCommand
    | CheckingCommand
    | RunAllInWebViewCommand
    | CompilingStartCommand
    | CompilingStopCommand
    | WaitingForSubmitCommand
    | SubmitFinishedCommand
    | SubmissionStatusCommand
    | SubmissionSnapshotCommand
    | SubmissionConnectionCommand
    | NotRunningCommand
    | RemoteMessageCommand
    | NewProblemCommand
    | UpdateOnlineJudgeEnvCommand;

export type CphEmptyResponse = {
    empty: true;
};

export type CphSubmitResponse = {
    url: string;
    empty: false;
    problemName: string;
    sourceCode: string;
    languageId: number;
};

export type WebViewpersistenceState = {
    judgeViews?: Record<string, ProblemJudgeView>;
};

export type OutputViewSettings = {
    outputLayout: 'sideBySide' | 'stacked';
    defaultTimeLimitMs?: number;
    runProfiles?: Array<{ id: RunProfile; name: string }>;
};

declare global {
    var context: vscode.ExtensionContext;
    var remoteMessage: string | undefined;
    var storedLogs: string;
    var logger: any;
}
