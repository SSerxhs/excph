import assert from "assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import test from "node:test";
import { selectLanguageOption, type LanguageId } from "@cph/protocol";
import { loadManifest, resolveCases } from "../manifest";
import type { LiveCase, LiveManifest } from "../types";

test("loads and filters a valid live manifest", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "excph-live-"));
  const source = path.join(directory, "answer.cpp");
  fs.writeFileSync(source, "int main() {}");
  const manifestPath = path.join(directory, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      cases: [
        {
          id: "cf-ac",
          oj: "codeforces",
          problem: {
            url: "https://codeforces.com/problemset/problem/4/A",
            id: "4A",
            contestId: "4",
            index: "A",
          },
          language: "cpp",
          sourceFile: "answer.cpp",
          expected: ["AC"],
        },
      ],
    }),
  );
  const manifest = loadManifest(manifestPath);
  const cases = resolveCases(manifest, manifestPath, {
    ojs: new Set(["codeforces"]),
  });
  assert.equal(cases.length, 1);
  assert.equal(cases[0].sourceFile, source);
});

test("rejects enabled Luogu live cases", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "excph-live-"));
  const manifestPath = path.join(directory, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      cases: [
        {
          id: "luogu-ac",
          oj: "luogu",
          problem: {
            url: "https://www.luogu.com.cn/problem/P1000",
            id: "P1000",
          },
          language: "cpp",
          sourceFile: "answer.cpp",
          expected: ["AC"],
        },
      ],
    }),
  );
  assert.throws(
    () => loadManifest(manifestPath),
    /submission path is disabled/,
  );
});

test("expands the exCPH language candidates for real page intersection", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "excph-live-"));
  for (const file of ["answer.cpp", "answer.py", "answer.rs"])
    fs.writeFileSync(path.join(directory, file), "source");
  const manifestPath = path.join(directory, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      cases: [
        {
          id: "cf-ac",
          oj: "codeforces",
          problem: {
            url: "https://codeforces.com/problemset/problem/4/A",
            id: "4A",
          },
          language: "each-supported",
          sourceFiles: {
            cpp: "answer.cpp",
            python: "answer.py",
            rust: "answer.rs",
          },
          expected: ["AC"],
        },
      ],
    }),
  );
  const manifest = loadManifest(manifestPath);
  assert.deepEqual(
    resolveCases(manifest, manifestPath, {}).map((item) => item.language),
    ["cpp", "python", "rust"],
  );
});

test("built-in smoke matrix covers languages and deterministic scenarios without a Cartesian product", () => {
  const manifestPath = path.resolve(
    __dirname,
    "..",
    "..",
    "catalog",
    "codeforces-smoke.json",
  );
  const manifest = loadManifest(manifestPath);
  const cases = resolveCases(manifest, manifestPath, {});
  assert.equal(cases.length, 10);
  assert.deepEqual([...new Set(cases.map((item) => item.language))].sort(), [
    "cpp",
    "python",
    "rust",
  ]);
  assert.deepEqual(
    [...new Set(cases.flatMap((item) => item.expected))].sort(),
    ["AC", "CE", "ILE", "MLE", "OLE", "RE", "TLE", "WA"],
  );
  assert.deepEqual([...new Set(cases.map((item) => item.scenario))].sort(), [
    "accepted",
    "compilation_error",
    "divide_by_zero",
    "interactive_idle",
    "memory_limit",
    "nonzero_exit",
    "output_limit",
    "runtime_error",
    "time_limit",
    "wrong_answer",
  ]);
});

test("matrix size follows language and result coverage rather than fixed scenario count", () => {
  for (const languages of [
    ["cpp"],
    ["cpp", "python"],
    ["cpp", "python", "rust"],
  ] satisfies LanguageId[][]) {
    const cases = resolveCases(
      coverageManifest(languages),
      "coverage.json",
      {},
    );
    assert.equal(cases.length, Math.max(languages.length, 2));
    assert.deepEqual(
      [...new Set(cases.map((item) => item.language))].sort(),
      [...languages].sort(),
    );
    assert.deepEqual(
      [...new Set(cases.flatMap((item) => item.expected))].sort(),
      ["AC", "RE"],
    );
    assert.equal(
      cases.filter((item) => item.expected[0] === "RE").length,
      Math.max(1, languages.length - 1),
    );
  }
});

test("disabled scenarios and CE alone cannot satisfy language coverage", () => {
  const manifest = coverageManifest(["cpp", "python", "rust"]);
  const matrix = manifest.matrix;
  assert.ok(matrix);
  matrix.targets[0].scenarioOverrides = { divide_by_zero: { enabled: false } };
  matrix.scenarios.push({
    id: "ce-rust",
    scenario: "compilation_error",
    expected: ["CE"],
    sourceFiles: { rust: "ce.rs" },
  });
  matrix.languageProbe = {
    scenario: "time_limit",
    expected: ["TLE"],
    sourceFiles: { rust: "tle.rs" },
  };
  const cases = resolveCases(manifest, "coverage.json", {});
  assert.equal(cases.length, 4);
  assert.ok(!cases.some((item) => item.id === "coverage-divide"));
  assert.equal(
    cases.find((item) => item.id === "coverage-ce-rust")?.language,
    "rust",
  );
  const probe = cases.find((item) => item.id === "coverage-language-rust");
  assert.equal(probe?.language, "rust");
  assert.deepEqual(probe?.expected, ["TLE"]);
});

test("coverage compaction preserves separate problem contexts and target entries", () => {
  const manifest = coverageManifest(["cpp"]);
  const matrix = manifest.matrix;
  assert.ok(matrix);
  matrix.targets[0].scenarioOverrides = {
    nonzero_exit: {
      problem: {
        url: "https://codeforces.com/contest/679/problem/A",
        id: "679A",
      },
    },
  };
  matrix.targets.push({ ...matrix.targets[0], id: "other-entry" });
  const cases = resolveCases(manifest, "coverage.json", {});
  assert.equal(cases.length, 6);
  for (const target of matrix.targets) {
    const selected = cases.filter((item) => item.target === target.id);
    assert.equal(selected.length, 3);
    assert.deepEqual(
      [...new Set(selected.map((item) => item.problem.id))].sort(),
      ["4A", "679A"],
    );
  }
});

test("all-OJ smoke matrix retains language and result coverage without redundant cases", () => {
  const manifestPath = path.resolve(
    __dirname,
    "..",
    "..",
    "catalog",
    "all-ojs-smoke.json",
  );
  const manifest = loadManifest(manifestPath);
  const cases = resolveCases(manifest, manifestPath, {});
  const ojs = new Set(cases.map((item) => item.oj));
  const languages = new Set(cases.map((item) => item.language));
  const scenarios = new Set(cases.map((item) => item.scenario));

  assert.equal(manifest.matrix?.targets.length, 15);
  assert.equal(manifest.matrix?.scenarios.length, 10);
  const probeCount = cases.filter((item) =>
    item.id.includes("-language-"),
  ).length;
  assert.equal(cases.length, 143);
  assert.equal(probeCount, 6);
  assert.equal(ojs.size, 14);
  assert.deepEqual([...languages].sort(), [
    "c",
    "cpp",
    "csharp",
    "go",
    "haskell",
    "java",
    "js",
    "python",
    "ruby",
    "rust",
  ]);
  const ptaRuntimeError = cases.find(
    (item) =>
      item.target === "pta" &&
      item.scenario === "runtime_error" &&
      !item.id.includes("-language-"),
  );
  assert.equal(ptaRuntimeError?.language, "rust");
  const hduRuntimeError = cases.find(
    (item) =>
      item.target === "hdu" &&
      item.scenario === "runtime_error" &&
      !item.id.includes("-language-"),
  );
  assert.equal(
    hduRuntimeError?.sourceFile.endsWith(
      path.join("fixtures", "hdu", "a-plus-b", "runtime-error.cpp"),
    ),
    true,
  );
  const ptaJavascriptProbe = cases.find(
    (item) =>
      item.target === "pta" &&
      item.language === "js" &&
      item.id.includes("-language-"),
  );
  assert.equal(ptaJavascriptProbe?.scenario, "time_limit");
  assert.deepEqual(ptaJavascriptProbe?.expected, ["TLE"]);
  assert.equal(scenarios.size, 10);
  for (const target of manifest.matrix?.targets ?? []) {
    const targetCases = cases.filter((item) =>
      item.id.startsWith(`${target.id}-`),
    );
    const regularCases = targetCases.filter(
      (item) => !item.id.includes("-language-"),
    );
    const languageCases = targetCases.filter((item) =>
      item.id.includes("-language-"),
    );
    const regularLanguages = new Set(
      regularCases
        .filter((item) => item.scenario !== "compilation_error")
        .map((item) => item.language),
    );
    const requiredResults: string[] = (manifest.matrix?.scenarios ?? [])
      .filter(
        (scenario) =>
          target.scenarioOverrides?.[scenario.scenario]?.enabled !== false,
      )
      .map((scenario) =>
        resultCoverageKey({
          problem:
            target.scenarioOverrides?.[scenario.scenario]?.problem ??
            target.problem,
          expected:
            target.scenarioOverrides?.[scenario.scenario]?.expected ??
            scenario.expected,
        }),
      );
    if (languageCases.length > 0) {
      const languageProbe = manifest.matrix?.languageProbe;
      assert.ok(languageProbe);
      requiredResults.push(
        resultCoverageKey({
          problem: target.problem,
          expected: languageProbe.expected,
        }),
      );
    }
    assert.deepEqual(
      [...new Set(targetCases.map(resultCoverageKey))].sort(),
      [...new Set(requiredResults)].sort(),
    );
    for (const item of targetCases) {
      const others = targetCases.filter((candidate) => candidate !== item);
      const coversLanguage =
        item.scenario !== "compilation_error" &&
        !others.some(
          (candidate) =>
            candidate.scenario !== "compilation_error" &&
            candidate.language === item.language,
        );
      const coversResult = !others.some(
        (candidate) => resultCoverageKey(candidate) === resultCoverageKey(item),
      );
      assert.ok(
        coversLanguage || coversResult,
        `${item.id} adds no language or result coverage`,
      );
    }
    assert.ok(
      regularCases.every((item) => target.languages.includes(item.language)),
    );
    assert.deepEqual(
      languageCases.map((item) => item.language).sort(),
      target.languages
        .filter((language) => !regularLanguages.has(language))
        .sort(),
    );
    assert.deepEqual(
      [...new Set(targetCases.map((item) => item.language))].sort(),
      [...target.languages].sort(),
    );
    const compilationError = regularCases.find(
      (item) => item.scenario === "compilation_error",
    );
    assert.ok(compilationError);
    assert.ok(
      regularCases.some(
        (item) =>
          item.language === compilationError.language &&
          item.scenario !== "compilation_error",
      ),
    );
    for (const language of target.languages) {
      assert.ok(
        targetCases.some(
          (item) =>
            item.language === language && item.scenario !== "compilation_error",
        ),
        `${target.id}/${language} is covered only by CE`,
      );
    }
    const hdu = cases.filter((item) => item.target === "hdu");
    assert.equal(hdu.length, 7);
    assert.deepEqual(
      hdu.map((item) => item.scenario),
      [
        "accepted",
        "wrong_answer",
        "compilation_error",
        "time_limit",
        "runtime_error",
        "memory_limit",
        "output_limit",
      ],
    );
    assert.deepEqual([...new Set(hdu.map((item) => item.language))].sort(), [
      "c",
      "cpp",
      "java",
    ]);
    assert.ok(
      languageCases.every(
        (item) =>
          item.scenario === "time_limit" &&
          item.expected.length === 1 &&
          item.expected[0] === "TLE",
      ),
    );
  }
  assert.ok(
    cases
      .filter((item) => item.target === "atcoder")
      .every((item) => item.submissionIntervalMs === 60_000),
  );
  assert.equal(
    cases.filter((item) => item.problem.url.includes("/gym/")).length,
    1,
  );
  const codeforces = cases.filter((item) => item.oj === "codeforces");
  assert.equal(codeforces.length, 12);
  assert.deepEqual(
    [...new Set(codeforces.map((item) => item.target))],
    ["codeforces"],
  );
  for (const route of ["/contest/", "/problemset/problem/"]) {
    assert.ok(
      codeforces.some(
        (item) =>
          item.problem.url.includes(route) &&
          item.scenario !== "compilation_error",
      ),
      `Codeforces must retain a non-CE ${route} case`,
    );
  }
  assert.equal(
    codeforces.find(
      (item) =>
        item.scenario === "time_limit" && !item.id.includes("-language-"),
    )?.problem.url,
    "https://codeforces.com/problemset/problem/4/A",
  );
  const libreoj = cases.filter((item) => item.oj === "libreoj");
  assert.equal(libreoj.length, 7);
  assert.ok(libreoj.every((item) => item.scenario !== "interactive_idle"));
  assert.ok(
    libreoj.every(
      (item) =>
        item.problem.url === "https://loj.ac/p/1" &&
        item.problem.id === "1" &&
        item.problem.index === "1",
    ),
  );
  assert.equal(
    cases.filter(
      (item) =>
        item.oj === "qoj" && item.problem.url.includes("/contest/3922/"),
    ).length,
    1,
  );
  const expectedByScenario = new Map([
    ["accepted", ["AC"]],
    ["wrong_answer", ["WA"]],
    ["compilation_error", ["CE"]],
    ["time_limit", ["TLE"]],
    ["runtime_error", ["RE"]],
    ["memory_limit", ["MLE"]],
    ["output_limit", ["OLE", "TLE", "RE", "WA"]],
    ["nonzero_exit", ["RE"]],
    ["divide_by_zero", ["RE"]],
    ["interactive_idle", ["ILE", "RE"]],
  ]);
  for (const item of cases.filter(
    (candidate) => !candidate.id.includes("-language-"),
  )) {
    const targetExpected =
      item.target === "yosupo" && item.scenario === "memory_limit"
        ? ["MLE", "RE"]
        : item.target === "yosupo" && item.scenario === "interactive_idle"
          ? ["TLE"]
          : item.target === "pta" && item.scenario === "interactive_idle"
            ? ["ILE", "RE", "TLE"]
            : expectedByScenario.get(item.scenario ?? "");
    assert.deepEqual(item.expected, targetExpected);
  }
});

const resultCoverageKey = (
  item: Pick<LiveCase, "problem" | "expected">,
): string => JSON.stringify([item.problem, [...item.expected].sort()]);

const coverageManifest = (languages: LanguageId[]): LiveManifest => ({
  schemaVersion: 1,
  matrix: {
    targets: [
      {
        id: "coverage",
        oj: "codeforces",
        problem: {
          url: "https://codeforces.com/problemset/problem/4/A",
          id: "4A",
        },
        languages,
        acceptedSourceFile: "ac.cpp",
      },
    ],
    scenarios: [
      { id: "ac", scenario: "accepted", expected: ["AC"], sourceFiles: {} },
      {
        id: "re",
        scenario: "runtime_error",
        expected: ["RE"],
        sourceFiles: { cpp: "re.cpp" },
      },
      {
        id: "nonzero",
        scenario: "nonzero_exit",
        expected: ["RE"],
        sourceFiles: { cpp: "nonzero.cpp", python: "nonzero.py" },
      },
      {
        id: "divide",
        scenario: "divide_by_zero",
        expected: ["RE"],
        sourceFiles: { cpp: "divide.cpp", rust: "divide.rs" },
      },
    ],
  },
});

test("all-OJ language intersections have independent evidence and match the shared selector", () => {
  const manifestPath = path.resolve(
    __dirname,
    "..",
    "..",
    "catalog",
    "all-ojs-smoke.json",
  );
  const catalogPath = path.resolve(
    __dirname,
    "..",
    "..",
    "catalog",
    "language-intersections.json",
  );
  const manifest = loadManifest(manifestPath);
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8")) as {
    excphLanguages: LanguageId[];
    targets: Record<
      string,
      {
        evidence: string;
        labels: Partial<Record<LanguageId, string>>;
      }
    >;
  };

  assert.deepEqual(catalog.excphLanguages, [
    "cpp",
    "python",
    "rust",
    "c",
    "js",
    "java",
    "ruby",
    "csharp",
    "go",
    "haskell",
  ]);
  assert.deepEqual(
    Object.keys(catalog.targets).sort(),
    (manifest.matrix?.targets ?? []).map((target) => target.id).sort(),
  );
  for (const target of manifest.matrix?.targets ?? []) {
    const evidence = catalog.targets[target.id];
    assert.ok(/^https?:\/\//.test(evidence.evidence));
    assert.deepEqual(Object.keys(evidence.labels), target.languages);
    for (const language of target.languages) {
      const label = evidence.labels[language];
      assert.ok(label);
      assert.equal(
        selectLanguageOption(language, [{ value: label, label }])?.label,
        label,
        `${target.id} evidence label ${label} must match ${language}`,
      );
    }
  }
});
