import test from "node:test";
import assert from "node:assert/strict";
import {
  canTransition,
  createCphProblemMetadata,
  identifyProblem,
  identifyParseProblem,
  isWithinSubmissionDebounce,
  languageFromFileName,
  normalizeVerdict,
  parseResourceBytes,
  parseResourceMilliseconds,
  parseCodeforcesContestReference,
  parseContestReference,
  selectLanguageOption,
  submissionStatusCode,
} from "../index";

test("parses Codeforces contest and gym references", () => {
  assert.deepEqual(parseCodeforcesContestReference("2257"), {
    contestId: "2257",
    kind: "contest",
  });
  assert.deepEqual(
    parseCodeforcesContestReference(
      "https://codeforces.com/gym/105000/problems",
    ),
    { contestId: "105000", kind: "gym" },
  );
  assert.equal(
    parseCodeforcesContestReference("https://example.com/contest/1"),
    null,
  );
});

test("parses supported whole-contest references", () => {
  assert.deepEqual(parseContestReference("abc350"), null);
  assert.deepEqual(
    parseContestReference(
      "https://atcoder.jp/contests/abc350/tasks/abc350_a?lang=en",
    ),
    {
      oj: "atcoder",
      contestId: "abc350",
      url: "https://atcoder.jp/contests/abc350/tasks",
    },
  );
  assert.deepEqual(
    parseContestReference("https://ac.nowcoder.com/acm/contest/127094/A"),
    {
      oj: "nowcoder",
      contestId: "127094",
      url: "https://ac.nowcoder.com/acm/contest/127094",
    },
  );
  assert.deepEqual(
    parseContestReference("https://qoj.ac/contest/851/problem/2868"),
    {
      oj: "qoj",
      contestId: "851",
      url: "https://qoj.ac/contest/851",
    },
  );
  assert.deepEqual(parseContestReference("2257"), {
    oj: "codeforces",
    contestId: "2257",
    kind: "contest",
    url: "https://codeforces.com/contest/2257",
  });
});

test("submission debounce blocks only the first 500 milliseconds", () => {
  assert.equal(isWithinSubmissionDebounce(1_000, 1_499), true);
  assert.equal(isWithinSubmissionDebounce(1_000, 1_500), false);
  assert.equal(isWithinSubmissionDebounce(1_000, 999), false);
});

test("identifies Codeforces URL variants", () => {
  assert.deepEqual(
    identifyProblem("https://codeforces.com/contest/1234/problem/A1"),
    {
      oj: "codeforces",
      problem: {
        url: "https://codeforces.com/contest/1234/problem/A1",
        id: "1234A1",
        contestId: "1234",
        index: "A1",
      },
    },
  );
  assert.equal(
    identifyProblem("https://codeforces.com/problemset/problem/4/A")?.problem
      .id,
    "4A",
  );
  assert.equal(
    identifyProblem("https://codeforces.com/gym/105000/problem/B")?.problem
      .contestId,
    "105000",
  );
});

test("identifies parse-only OJ URLs and builds stable metadata", () => {
  assert.equal(
    identifyParseProblem("https://cses.fi/problemset/task/1068/"),
    null,
  );
  assert.equal(
    identifyParseProblem("https://www.acwing.com/problem/content/2/"),
    null,
  );
  assert.equal(identifyParseProblem("https://dmoj.ca/problem/ccc00s1"), null);
  assert.deepEqual(
    identifyParseProblem(
      "https://atcoder.jp/contests/abc350/tasks/abc350_a?lang=en",
    ),
    {
      oj: "atcoder",
      problemId: "abc350_a",
      contestId: "abc350",
      index: "a",
      canonicalUrl: "https://atcoder.jp/contests/abc350/tasks/abc350_a",
    },
  );
  assert.equal(
    identifyParseProblem("https://open.kattis.com/problems/hello")?.oj,
    "kattis",
  );
  assert.equal(
    identifyParseProblem("https://hydro.ac/d/example/p/P1000")?.contestId,
    "example",
  );
  const metadata = createCphProblemMetadata(
    "https://codeforces.com/problemset/problem/4/A?locale=en",
    "cph-browser/codeforces",
    "2026-01-01T00:00:00.000Z",
  );
  assert.equal(metadata?.problemId, "4A");
  assert.equal(
    metadata?.canonicalUrl,
    "https://codeforces.com/problemset/problem/4/A",
  );
  assert.equal(metadata?.sourceUrl.includes("?locale=en"), true);
  assert.equal(
    identifyParseProblem(
      "https://codeforces.com/group/abc/contest/123/problem/B",
    )?.problemId,
    "123B",
  );
  assert.equal(
    identifyParseProblem(
      "https://ac.nowcoder.com/acm/contest/127094?problemId=C",
    )?.problemId,
    "127094C",
  );
});

test("identifies Luogu URL variants", () => {
  assert.equal(
    identifyProblem("https://www.luogu.com.cn/problem/P1000")?.problem.id,
    "P1000",
  );
  const contest = identifyProblem(
    "https://www.luogu.com.cn/contest/123/problem/T456",
  );
  assert.equal(contest?.problem.contestId, "123");
  assert.equal(contest?.problem.id, "T456");
});

test("identifies Nowcoder contest and problem URLs", () => {
  const contest = identifyProblem(
    "https://ac.nowcoder.com/acm/contest/127094/B",
  );
  assert.equal(contest?.oj, "nowcoder");
  assert.equal(contest?.problem.contestId, "127094");
  assert.equal(contest?.problem.index, "B");
  assert.equal(
    identifyProblem("https://ac.nowcoder.com/acm/problem/231954")?.problem.id,
    "231954",
  );
  assert.equal(
    identifyProblem("https://ac.nowcoder.com/acm/problem/NC231954")?.problem.id,
    "231954",
  );
  assert.equal(
    identifyProblem("https://ac.nowcoder.com/acm/contest/127094?problemId=B")
      ?.problem.index,
    "B",
  );
  const practice = identifyProblem(
    "https://www.nowcoder.com/practice/0bd9ece6af5e47e4ba54a40217dccdfe?channelPut=tracker2",
  );
  assert.equal(practice?.oj, "nowcoder");
  assert.equal(practice?.problem.id, "0bd9ece6af5e47e4ba54a40217dccdfe");
  assert.equal(
    practice?.problem.url,
    "https://www.nowcoder.com/practice/0bd9ece6af5e47e4ba54a40217dccdfe",
  );
  assert.equal(
    identifyParseProblem(
      "https://www.nowcoder.com/practice/0bd9ece6af5e47e4ba54a40217dccdfe?channelPut=tracker2",
    )?.canonicalUrl,
    "https://www.nowcoder.com/practice/0bd9ece6af5e47e4ba54a40217dccdfe",
  );
});

test("identifies AtCoder submission identities", () => {
  assert.deepEqual(
    identifyProblem(
      "https://atcoder.jp/contests/abc350/tasks/abc350_a?lang=en",
    ),
    {
      oj: "atcoder",
      problem: {
        url: "https://atcoder.jp/contests/abc350/tasks/abc350_a?lang=en",
        id: "abc350_a",
        contestId: "abc350",
        index: "a",
      },
    },
  );
});

test("identifies QOJ and PTA URL variants", () => {
  assert.equal(
    identifyProblem("https://qoj.ac/problem/112/statement/default")?.problem.id,
    "112",
  );
  const qojContest = identifyProblem("https://qoj.ac/contest/851/problem/2868");
  assert.equal(qojContest?.problem.contestId, "851");
  assert.equal(qojContest?.problem.id, "2868");
  const uoj = identifyProblem("https://uoj.ac/problem/1");
  assert.equal(uoj?.oj, "qoj");
  assert.equal(uoj?.problem.id, "1");
  assert.equal(uoj?.problem.url, "https://uoj.ac/problem/1");
  assert.equal(
    identifyParseProblem("https://uoj.ac/problem/1")?.canonicalUrl,
    "https://uoj.ac/problem/1",
  );
  const pta = identifyProblem(
    "https://pintia.cn/problem-sets/994805046380707840/exam/problems/type/7?problemSetProblemId=994805136889593856",
  );
  assert.equal(pta?.oj, "pta");
  assert.equal(pta?.problem.contestId, "994805046380707840");
  assert.equal(pta?.problem.id, "994805136889593856");
  assert.equal(
    identifyParseProblem(
      "https://pintia.cn/problem-sets/994805046380707840/exam/problems/994805136889593856",
    )?.oj,
    "pta",
  );
});

test("identifies LOJ and VJudge submission URLs", () => {
  assert.deepEqual(identifyProblem("https://loj.ac/p/1001"), {
    oj: "libreoj",
    problem: {
      url: "https://loj.ac/p/1001",
      id: "1001",
      index: "1001",
    },
  });
  assert.deepEqual(identifyProblem("https://vjudge.net/problem/UVA-100"), {
    oj: "virtualjudge",
    problem: {
      url: "https://vjudge.net/problem/UVA-100",
      id: "UVA-100",
      index: "UVA-100",
    },
  });
});

test("identifies Library Checker problem URLs for parsing and submission", () => {
  const url = "https://judge.yosupo.jp/problem/static_range_sum?lang=en";
  assert.deepEqual(identifyProblem(url), {
    oj: "yosupo",
    problem: {
      url,
      id: "static_range_sum",
      index: "static_range_sum",
    },
  });
  assert.deepEqual(identifyParseProblem(url), {
    oj: "yosupo",
    problemId: "static_range_sum",
    contestId: undefined,
    index: "static_range_sum",
    canonicalUrl: "https://judge.yosupo.jp/problem/static_range_sum",
  });
});

test("identifies Kattis archive/contest and SPOJ namespace URLs", () => {
  assert.deepEqual(
    identifyProblem("https://open.kattis.com/problems/different"),
    {
      oj: "kattis",
      problem: {
        url: "https://open.kattis.com/problems/different",
        id: "different",
        contestId: undefined,
        index: "different",
      },
    },
  );
  const contest = identifyProblem(
    "https://open.kattis.com/contests/nwerc24/problems/different",
  );
  assert.equal(contest?.oj, "kattis");
  assert.equal(contest?.problem.contestId, "nwerc24");
  assert.equal(contest?.problem.id, "different");
  const spoj = identifyProblem("https://www.spoj.com/SPOJ/problems/TEST/");
  assert.equal(spoj?.oj, "spoj");
  assert.equal(spoj?.problem.contestId, "SPOJ");
  assert.equal(spoj?.problem.id, "TEST");
  assert.equal(
    identifyParseProblem("https://www.spoj.com/problems/test/")?.problemId,
    "TEST",
  );
});

test("identifies HDU standard and contest problem URLs", () => {
  assert.deepEqual(
    identifyProblem("https://acm.hdu.edu.cn/showproblem.php?pid=1000"),
    {
      oj: "hdu",
      problem: {
        url: "https://acm.hdu.edu.cn/showproblem.php?pid=1000",
        id: "1000",
        contestId: undefined,
        index: "1000",
      },
    },
  );
  const contest = identifyParseProblem(
    "https://acm.hdu.edu.cn/diy/contest_showproblem.php?pid=1001&cid=88",
  );
  assert.equal(contest?.oj, "hdu");
  assert.equal(contest?.contestId, "88");
  assert.equal(contest?.problemId, "1001");
  assert.equal(
    contest?.canonicalUrl,
    "https://acm.hdu.edu.cn/diy/contest_showproblem.php?cid=88&pid=1001",
  );
});

test("identifies Hydro domains and Jisuanke problem URLs", () => {
  assert.deepEqual(identifyProblem("https://hydro.ac/p/H1000"), {
    oj: "hydro",
    problem: {
      url: "https://hydro.ac/p/H1000",
      id: "H1000",
      contestId: undefined,
      index: "H1000",
    },
  });
  const domain = identifyProblem("https://hydro.ac/d/system/p/1");
  assert.equal(domain?.oj, "hydro");
  assert.equal(domain?.problem.contestId, "system");
  assert.equal(domain?.problem.id, "1");
  assert.deepEqual(identifyProblem("https://www.jisuanke.com/problem/T1001"), {
    oj: "jisuanke",
    problem: {
      url: "https://www.jisuanke.com/problem/T1001",
      id: "T1001",
      index: "T1001",
    },
  });
  assert.equal(
    identifyParseProblem("https://www.jisuanke.com/problem/T1001")?.oj,
    "jisuanke",
  );
});

test("identifies CodeChef practice, contest and submit URLs", () => {
  assert.deepEqual(
    identifyProblem("https://www.codechef.com/problems/FLOW001"),
    {
      oj: "codechef",
      problem: {
        url: "https://www.codechef.com/problems/FLOW001",
        id: "FLOW001",
        contestId: undefined,
        index: "FLOW001",
      },
    },
  );
  const contest = identifyProblem(
    "https://www.codechef.com/START100/submit/TEST",
  );
  assert.equal(contest?.oj, "codechef");
  assert.equal(contest?.problem.contestId, "START100");
  assert.equal(contest?.problem.id, "TEST");
  assert.equal(
    identifyParseProblem("https://www.codechef.com/START100/problems/TEST")
      ?.canonicalUrl,
    "https://www.codechef.com/START100/problems/TEST",
  );
  const course = identifyProblem(
    "https://www.codechef.com/practice/course/arrays-strings-sorting/INTARR01/problems/MISSP",
  );
  assert.equal(course?.oj, "codechef");
  assert.equal(course?.problem.contestId, "INTARR01");
  assert.equal(course?.problem.id, "MISSP");
  assert.equal(
    identifyParseProblem(
      "https://www.codechef.com/practice/course/arrays-strings-sorting/INTARR01/problems/MISSP",
    )?.canonicalUrl,
    "https://www.codechef.com/practice/course/arrays-strings-sorting/INTARR01/problems/MISSP",
  );
});

test("selects languages by names instead of fixed ids", () => {
  const options = [
    { value: "1", label: "GNU G++17" },
    { value: "2", label: "GNU G++23" },
    { value: "3", label: "PyPy 3.10" },
    { value: "4", label: "Rust 2021" },
    { value: "5", label: "Clang++ C++26" },
    { value: "6", label: "Rust stable 1.89" },
    { value: "7", label: "Rust nightly 1.92 (2024)" },
  ];
  assert.equal(selectLanguageOption("cpp", options)?.value, "2");
  assert.equal(selectLanguageOption("python", options)?.value, "3");
  assert.equal(selectLanguageOption("rust", options)?.value, "6");
  assert.equal(languageFromFileName("main.rs"), "rust");
});

test("selects every exCPH language without confusing similar names", () => {
  const options = [
    { value: "c", label: "GNU C17" },
    { value: "cpp", label: "GNU C++23" },
    { value: "js", label: "Node.js 22" },
    { value: "java", label: "Java 21" },
    { value: "ruby", label: "Ruby 3.3" },
    { value: "cs", label: "C# 12 (.NET 8)" },
    { value: "go", label: "Go 1.23" },
    { value: "hs", label: "Haskell GHC 9.8" },
  ];
  assert.equal(selectLanguageOption("c", options)?.value, "c");
  assert.equal(selectLanguageOption("js", options)?.value, "js");
  assert.equal(selectLanguageOption("java", options)?.value, "java");
  assert.equal(selectLanguageOption("ruby", options)?.value, "ruby");
  assert.equal(selectLanguageOption("csharp", options)?.value, "cs");
  assert.equal(selectLanguageOption("go", options)?.value, "go");
  assert.equal(selectLanguageOption("haskell", options)?.value, "hs");
  assert.equal(
    selectLanguageOption("c", [{ value: "plain-c", label: "C" }])?.value,
    "plain-c",
  );
  assert.equal(
    selectLanguageOption("csharp", [{ value: "dotnet", label: ".NET 9" }])
      ?.value,
    "dotnet",
  );
  assert.equal(languageFromFileName("Main.java"), "java");
  assert.equal(languageFromFileName("main.cs"), "csharp");
});

test("selects the newest standard within the preferred C++ compiler family", () => {
  const standards = [
    { value: "98", label: "GNU C++98" },
    { value: "11", label: "GNU C++11" },
    { value: "14", label: "GNU C++14" },
    { value: "17", label: "GNU C++17" },
    { value: "20", label: "GNU C++20" },
    { value: "23", label: "GNU++23" },
  ];
  assert.equal(selectLanguageOption("cpp", standards)?.value, "23");
  assert.equal(
    selectLanguageOption("cpp", [
      { value: "clang", label: "Clang C++20" },
      { value: "gnu", label: "GNU C++20" },
    ])?.value,
    "gnu",
  );
});

test("honors configurable Python and C++ compiler family preferences", () => {
  const cppOptions = [
    { value: "gnu23", label: "GNU C++23" },
    { value: "clang20", label: "Clang C++20" },
  ];
  assert.equal(
    selectLanguageOption("cpp", cppOptions, { cpp: "clang" })?.value,
    "clang20",
  );
  assert.equal(
    selectLanguageOption("cpp", [cppOptions[0]], { cpp: "clang" })?.value,
    "gnu23",
  );

  const pythonOptions = [
    { value: "pypy310", label: "PyPy 3.10" },
    { value: "python312", label: "Python 3.12" },
  ];
  assert.equal(
    selectLanguageOption("python", pythonOptions, { python: "python" })?.value,
    "python312",
  );
  assert.equal(
    selectLanguageOption("python", [pythonOptions[0]], { python: "python" })
      ?.value,
    "pypy310",
  );
});

test("normalizes verdicts and protects terminal transitions", () => {
  assert.equal(normalizeVerdict("Testing"), "judging");
  assert.equal(normalizeVerdict("Queuing"), "judging");
  assert.equal(normalizeVerdict("WJ"), "judging");
  assert.equal(normalizeVerdict("Pending"), "judging");
  assert.equal(normalizeVerdict("OK"), "accepted");
  assert.equal(normalizeVerdict("100 ✓"), "accepted");
  assert.equal(normalizeVerdict("Wrong answer"), "rejected");
  assert.equal(normalizeVerdict("答案正确"), "accepted");
  assert.equal(normalizeVerdict("等待评测"), "judging");
  assert.equal(normalizeVerdict("正在评测"), "judging");
  assert.equal(canTransition("submitted", "judging"), true);
  assert.equal(canTransition("accepted", "judging"), false);
});

test("pretests passed is accepted and previously rejected history renders as AC", () => {
  for (const verdict of [
    "Pretest passed", "Pretests passed", "PRETESTS_PASSED",
    " pretests   passed ", "Pretests-passed",
  ]) {
    assert.equal(normalizeVerdict(verdict), "accepted", verdict);
    assert.equal(submissionStatusCode({ state: "accepted", verdict }), "AC", verdict);
    assert.equal(submissionStatusCode({ state: "rejected", verdict }), "AC", verdict);
  }
  for (const verdict of ["Pretests failed", "Pretests not passed", "Not pretests passed"]) {
    assert.equal(normalizeVerdict(verdict), "rejected", verdict);
    assert.notEqual(submissionStatusCode({ state: "rejected", verdict }), "AC", verdict);
  }
  assert.equal(normalizeVerdict("Running on pretest 2"), "judging");
  assert.equal(submissionStatusCode({ state: "rejected", verdict: "Unknown verdict" }), "UKE");
});

test("shares verdict and resource parsing across browser and VS Code", () => {
  assert.equal(submissionStatusCode({ state: "submitted" }), "JUDGING");
  assert.equal(submissionStatusCode({ state: "judging" }), "JUDGING");
  assert.equal(
    submissionStatusCode({ state: "rejected", verdict: "段错误" }),
    "RE",
  );
  assert.equal(
    submissionStatusCode({
      state: "rejected",
      verdict: "NON_ZERO_EXIT_CODE",
      oj: "pta",
    }),
    "RE",
  );
  assert.equal(
    submissionStatusCode({ state: "rejected", verdict: "超时" }),
    "TLE",
  );
  assert.equal(
    submissionStatusCode({
      state: "rejected",
      verdict: "Compile Error",
      oj: "qoj",
    }),
    "CE",
  );
  assert.equal(
    submissionStatusCode({ state: "rejected", verdict: "TL", oj: "qoj" }),
    "TLE",
  );
  assert.equal(
    submissionStatusCode({ state: "rejected", verdict: "ML", oj: "qoj" }),
    "MLE",
  );
  assert.equal(
    submissionStatusCode({ state: "rejected", verdict: "90", oj: "qoj" }),
    "REJ",
  );
  assert.equal(parseResourceMilliseconds("1.5 s"), 1500);
  assert.equal(parseResourceBytes("4 KiB"), 4096);
});
