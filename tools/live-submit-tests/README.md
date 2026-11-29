# exCPH real submission tests

This developer-only runner creates real, irreversible OJ submissions through
the installed exCPH browser backend. It is intentionally excluded from every
release archive and from the default test/build/CI commands.

## Safety model

- Run a dry-run first. Real submissions require `--confirm-live-submit`.
- Cases are always executed serially.
- Close the VS Code window that owns `127.0.0.1:27121` before a live run.
- Keep the browser and the installed exCPH browser extension open.
- The runner reuses the browser's current OJ login sessions. It never accepts
  account passwords, cookies, CSRF values, or pairing tokens as arguments.
- Retryable CAPTCHA/Cloudflare gates pause the current case and the batch.
  Complete verification in the browser; the same owned source snapshot can
  continue without starting another job. Verification is never bypassed.
- The existing case timeout (10 minutes by default, including earlier waits)
  still applies. If verification expires or a gate cannot safely resume,
  the case is blocked and later cases are not dispatched. Cancellation clears
  an unsubmitted job; a confirmed submission only stops being tracked.
- Once the browser has attempted a job, the runner tracks or recovers that
  exact submission and never retries it automatically.

## Commands

Validate and print the built-in Codeforces matrix without submitting:

```powershell
corepack pnpm test:live-submit
```

The main built-in smoke problem is Codeforces `4A - Watermelon`; interactive
ILE uses Codeforces `679A - Bear and Prime 100`. The default matrix does not
build a language/verdict Cartesian product. It uses ten submissions to cover
three languages and ten deterministic result scenarios:

- AC, WA, CE, TLE, RE, MLE, and OLE
- Non-zero exit and integer divide-by-zero as separate RE mechanisms
- ILE on an actual interactive problem

Every submitted source receives an independent random eight-hex-digit trailing
comment before hashing and dispatch, preventing OJs from rejecting consecutive
test cases as duplicate code.

HDU's three RE probes are site-specific. The observed submissions `40981550`
(`std::abort`), `40981547` (`return 1`), and `40981548` (`return 1 / zero`)
were actually judged WA, not misparsed RE. GNU compilers can eliminate the
last expression's division even with a volatile divisor. The runtime-error
fixture now exhausts the stack by recursion. Each call has a live 4 KiB frame;
a volatile function pointer and a post-call volatile read prevent the compiler
from replacing recursive calls with a constant-stack loop or tail call.
The other two fixtures use an explicit Win32 exception-status process exit
and GNU x86 inline assembly for hardware integer division by zero.
The exit-status probe does not perform an invalid memory access; it tests
whether HDU recognizes that nonzero process status.
These mechanisms target HDU's GNU/Win32 environment, not other OJs.
The adaptive preset retains only recursive stack exhaustion: the other two mechanisms add
neither another language nor another verdict on HDU. Their fixtures remain
available for explicitly configured investigations, outside the default batch.
They remain **unconfirmed by a real HDU submission** until manually run through
the production browser adapter. The expected verdict remains strictly RE;
WA/CE or any other result still fails, and historical failures are preserved.
The [HDU FAQ](https://acm.hdu.edu.cn/faq.php) documents runtime exceptions,
but does not guarantee how a particular GNU or CRT termination is judged.

PE/format errors, partial scores, IE, security violations, and UKE are exposed
in the UI but are not falsely included in the default Codeforces batch: those
results require an OJ and problem that can produce them reliably. Select the
corresponding scenario, provide that site's problem and source, and the runner
will validate the exact production verdict.

Run selected real cases:

```powershell
corepack pnpm test:live-submit -- --case codeforces-cpp-ac,codeforces-cpp-wa --confirm-live-submit
```

Filter a custom batch:

```powershell
corepack pnpm test:live-submit -- --manifest D:\tests\my-live-cases.json --oj codeforces,atcoder --language cpp,python --verdict AC,WA --confirm-live-submit
```

Inspect public pages configured as verdict sources:

```powershell
corepack pnpm test:live-submit:discover
```

Start the local graphical runner:

```powershell
corepack pnpm test:live-submit:ui
```

Open the printed `http://127.0.0.1:27122` address in the browser you already
use. The UI does not open Edge or another browser automatically. It contains
OJ and language filters, per-case selection, and a submission button. There are
15 targets: Codeforces shares one language/verdict matrix across
`problemset/problem/...` and `contest/.../problem/...`, while Nowcoder separately covers
`ac.nowcoder.com/acm/contest/...` and `www.nowcoder.com/practice/...`; the
other 12 enabled OJs have one target each. Cases are compacted independently
for each target: every retained case must provide a supported language or a
problem/verdict expectation that would otherwise be uncovered. Multiple RE
mechanisms are retained when they cover different otherwise-untested languages;
they are not all kept when a small language intersection makes them redundant.
CE alone never establishes language coverage. Remaining language gaps use
non-CE probes, and retained cases keep their original languages and identities.
Explicit `cases` lists (including the CLI's fault-mechanism preset) are not
compacted; this rule applies to automatically generated `matrix` entries.

The current preset has 143 cases, including two single-submission contest/gym
smokes. HDU has seven cases covering C/C++/Java and the seven basic results.
Its non-interactive A+B problem no longer receives an ILE probe. This does not
relax any remaining verdict expectation or rewrite historical results.
Selecting cases or a filtered batch starts only those presets; there is no
custom source form or typed confirmation. Live events, result links, and
cancellation remain available.
The UI has one Codeforces filter and two independent Nowcoder filters.
Codeforces contains 11 shared matrix cases plus the single Gym smoke; both
contest and problemset routes retain non-CE cases. Old split-group reports are
matched to the new group only when OJ, exact problem URL, language, scenario
and expectations still match. Missing route evidence is not guessed, and
the archived reports are never rewritten.
LibreOJ uses the public A+B problem `https://loj.ac/p/1`, whose public API
returns the sample `1 2` / `3`. The former `/p/1000` returns
`PERMISSION_DENIED`; those records do not count as history for problem 1.
The new problem is non-interactive, so its preset does not include an ILE probe.
The production adapter reads C and Java alongside C++/Python/Rust, rather
than discarding those live primary-language options.
Each target's language list is an offline-maintained intersection based on raw
OJ pages/APIs or official documentation, not on the adapter under test. The
adapter re-reads the live page only as a drift/safety check before submission.
After a batch, the page shows the overall pass rate and separate passed,
failed, blocked, and skipped counts. Every non-passing case is listed with its
target, language, scenario, expected and actual verdict, reason, and detail
link; the log is supplemental rather than the only result view.
Verdict checks are strict. A scenario targeting OLE only passes on OLE; an OJ
that reports the same trigger as RE is counted as failed rather than accepted
as an alias. The same rule applies to MLE/RE, ILE/TLE, and WA/PE differences.
The UI uses a per-process random token and rejects cross-origin requests so
another web page cannot trigger a real submission.

`--yes` skips the typed confirmation but still requires
`--confirm-live-submit`. It is intended only for an already supervised local
run, not CI.

## Production-path requirement

The runner may prepare cases independently, but it only sends the production
`submit_request` protocol message. The installed browser extension must then
execute:

```text
backgroundScript.startJob
  -> multiOjContentScript
  -> loadLanguages
  -> selectLanguage
  -> submit
  -> findReceipt/recoverReceipt
  -> observe
```

A result is rejected unless browser diagnostics prove that the production
adapter matched the page, reserved the one allowed attempt, started the real
adapter submission, and obtained a real receipt. There is no direct OJ POST,
mock adapter, or synthetic receipt path in this runner.

## Manifest

Each case supplies an exact public problem and a source fixture:

```json
{
  "schemaVersion": 1,
  "defaults": {
    "timeoutMs": 600000,
    "intervalMs": 5000,
    "maxSubmissions": 10
  },
  "cases": [
    {
      "id": "codeforces-cpp-ac",
      "oj": "codeforces",
      "problem": {
        "url": "https://codeforces.com/problemset/problem/4/A",
        "id": "4A",
        "contestId": "4",
        "index": "A"
      },
      "language": "cpp",
      "sourceFile": "../fixtures/codeforces/watermelon/ac.cpp",
      "expected": ["AC"]
    }
  ]
}
```

To test the intersection between a site's live language list and exCPH's
languages, use one matrix definition:

```json
{
  "id": "site-ac",
  "oj": "codeforces",
  "problem": {
    "url": "https://codeforces.com/problemset/problem/4/A",
    "id": "4A"
  },
  "language": "each-supported",
  "sourceFiles": {
    "cpp": "../fixtures/site/ac.cpp",
    "python": "../fixtures/site/ac.py",
    "rust": "../fixtures/site/ac.rs"
  },
  "expected": ["AC"]
}
```

The runner expands these candidates serially. The production adapter reads the
actual page language list; unavailable candidates become skipped cases without
clicking Submit.

Supported expected codes are `AC`, `WA`, `CE`, `TLE`, `RE`, `MLE`, `PE`,
`ILE`, and `UKE`. An OJ/language combination that the real page does not
support is reported as skipped. Luogu cases must remain disabled while its
production submission path is disabled.

Reports are written to `reports/` as JSON and JUnit XML. They contain hashes,
submission IDs, links, events, and sanitized diagnostics, but not source code
or browser credentials.
