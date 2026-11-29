import fs from "fs";
import path from "path";
import {
  languageFromFileName,
  type LanguageId,
  type OjId,
} from "@cph/protocol";
import type {
  ExpectedVerdict,
  LiveCase,
  LiveCaseDefinition,
  LiveManifest,
  LiveMatrixScenario,
  LiveMatrixTarget,
} from "./types";

const OJS = new Set<OjId>([
  "codeforces",
  "nowcoder",
  "luogu",
  "atcoder",
  "qoj",
  "pta",
  "libreoj",
  "virtualjudge",
  "yosupo",
  "hdu",
  "codechef",
  "kattis",
  "spoj",
  "hydro",
  "jisuanke",
]);
const LANGUAGES = new Set<LanguageId>([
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
const VERDICTS = new Set<ExpectedVerdict>([
  "AC",
  "WA",
  "CE",
  "TLE",
  "RE",
  "MLE",
  "OLE",
  "PE",
  "IE",
  "ILE",
  "SV",
  "PART",
  "PARTIAL",
  "OVR",
  "REJ",
  "UKE",
]);

export const loadManifest = (manifestPath: string): LiveManifest => {
  const absolute = path.resolve(manifestPath);
  const parsed: unknown = JSON.parse(fs.readFileSync(absolute, "utf8"));
  assertManifest(parsed, absolute);
  return parsed;
};

export const resolveCases = (
  manifest: LiveManifest,
  manifestPath: string,
  filters: {
    ojs?: Set<string>;
    languages?: Set<string>;
    verdicts?: Set<string>;
    caseIds?: Set<string>;
  },
): LiveCase[] => {
  const directory = path.dirname(path.resolve(manifestPath));
  return manifestCases(manifest)
    .filter((item) => item.enabled !== false)
    .filter((item) => !filters.ojs || filters.ojs.has(item.oj))
    .flatMap(expandLanguages)
    .filter(
      (item) => !filters.languages || filters.languages.has(item.language),
    )
    .filter(
      (item) =>
        !filters.verdicts ||
        item.expected.some((verdict) => filters.verdicts?.has(verdict)),
    )
    .filter((item) => !filters.caseIds || filters.caseIds.has(item.id))
    .map((item) => ({
      ...item,
      sourceFile: path.resolve(directory, item.sourceFile),
    }));
};

function assertManifest(
  value: unknown,
  manifestPath: string,
): asserts value is LiveManifest {
  if (!value || typeof value !== "object")
    throw new Error(`Invalid manifest object: ${manifestPath}`);
  const manifest = value as Partial<LiveManifest>;
  if (
    manifest.schemaVersion !== 1 ||
    (!Array.isArray(manifest.cases) && !manifest.matrix)
  )
    throw new Error(`Unsupported live manifest: ${manifestPath}`);
  const ids = new Set<string>();
  for (const item of manifest.cases ?? []) {
    assertCase(item, ids);
  }
  if (manifest.matrix) {
    assertMatrix(manifest.matrix.targets, manifest.matrix.scenarios);
    if (manifest.matrix.languageProbe) {
      const sources = Object.entries(manifest.matrix.languageProbe.sourceFiles);
      if (
        sources.length === 0 ||
        sources.some(
          ([language, source]) =>
            !LANGUAGES.has(language as LanguageId) ||
            typeof source !== "string" ||
            !source.trim(),
        )
      ) {
        throw new Error("Language probe has invalid sources.");
      }
    }
    for (const item of expandMatrix(
      manifest.matrix.targets,
      manifest.matrix.scenarios,
      manifest.matrix.languageProbe,
    )) {
      assertCase(item, ids);
    }
  }
  assertPositive(manifest.defaults?.timeoutMs, "defaults.timeoutMs");
  assertPositive(manifest.defaults?.intervalMs, "defaults.intervalMs", true);
  assertPositive(manifest.defaults?.maxSubmissions, "defaults.maxSubmissions");
}

const assertCase = (item: LiveCaseDefinition, ids: Set<string>): void => {
  if (!item || typeof item !== "object")
    throw new Error("Each live case must be an object.");
  if (!item.id?.trim() || ids.has(item.id))
    throw new Error(`Invalid or duplicate live case id: ${item.id}`);
  ids.add(item.id);
  if (!OJS.has(item.oj)) throw new Error(`Unsupported OJ: ${item.oj}`);
  if (item.language !== "each-supported" && !LANGUAGES.has(item.language))
    throw new Error(`Unsupported language: ${item.language}`);
  if (item.oj === "luogu" && item.enabled !== false)
    throw new Error(
      `Case ${item.id} targets Luogu, whose production submission path is disabled.`,
    );
  if (!item.problem?.url || !item.problem.id)
    throw new Error(`Case ${item.id} has invalid problem identity.`);
  try {
    const url = new URL(item.problem.url);
    if (!["http:", "https:"].includes(url.protocol))
      throw new Error("unsupported URL protocol");
  } catch {
    throw new Error(`Case ${item.id} has invalid problem URL.`);
  }
  if (item.language === "each-supported") {
    const sources = Object.entries(item.sourceFiles ?? {});
    if (
      sources.length === 0 ||
      sources.some(
        ([language, source]) =>
          !LANGUAGES.has(language as LanguageId) ||
          typeof source !== "string" ||
          !source.trim(),
      )
    ) {
      throw new Error(`Case ${item.id} has invalid language sources.`);
    }
  } else if (!item.sourceFile?.trim()) {
    throw new Error(`Case ${item.id} has no source file.`);
  }
  if (
    !Array.isArray(item.expected) ||
    item.expected.length === 0 ||
    item.expected.some((verdict) => !VERDICTS.has(verdict))
  ) {
    throw new Error(`Case ${item.id} has invalid expected verdicts.`);
  }
  assertPositive(item.timeoutMs, `${item.id}.timeoutMs`);
  assertPositive(item.submissionIntervalMs, `${item.id}.submissionIntervalMs`);
};

const manifestCases = (manifest: LiveManifest): LiveCaseDefinition[] => [
  ...(manifest.cases ?? []),
  ...(manifest.matrix
    ? expandMatrix(
        manifest.matrix.targets,
        manifest.matrix.scenarios,
        manifest.matrix.languageProbe,
      )
    : []),
];

const assertMatrix = (
  targets: LiveMatrixTarget[],
  scenarios: LiveMatrixScenario[],
): void => {
  if (!Array.isArray(targets) || targets.length === 0)
    throw new Error("Live matrix must define at least one target.");
  if (!Array.isArray(scenarios) || scenarios.length === 0)
    throw new Error("Live matrix must define at least one scenario.");
  const targetIds = new Set<string>();
  for (const target of targets) {
    if (!target.id?.trim() || targetIds.has(target.id))
      throw new Error(`Invalid matrix target id: ${target.id}`);
    targetIds.add(target.id);
    if (!OJS.has(target.oj)) throw new Error(`Unsupported OJ: ${target.oj}`);
    if (
      !Array.isArray(target.languages) ||
      target.languages.length === 0 ||
      target.languages.some((language) => !LANGUAGES.has(language))
    ) {
      throw new Error(`Matrix target ${target.id} has invalid languages.`);
    }
    if (!target.acceptedSourceFile?.trim())
      throw new Error(`Matrix target ${target.id} has no accepted source.`);
    assertPositive(
      target.submissionIntervalMs,
      `${target.id}.submissionIntervalMs`,
    );
  }
  const scenarioIds = new Set<string>();
  for (const scenario of scenarios) {
    if (!scenario.id?.trim() || scenarioIds.has(scenario.id))
      throw new Error(`Invalid matrix scenario id: ${scenario.id}`);
    scenarioIds.add(scenario.id);
    if (scenario.scenario === "accepted") continue;
    const sources = Object.entries(scenario.sourceFiles);
    if (
      sources.length === 0 ||
      sources.some(
        ([language, source]) =>
          !LANGUAGES.has(language as LanguageId) ||
          typeof source !== "string" ||
          !source.trim(),
      )
    ) {
      throw new Error(
        `Matrix scenario ${scenario.id} has invalid language sources.`,
      );
    }
  }
};

const expandMatrix = (
  targets: LiveMatrixTarget[],
  scenarios: LiveMatrixScenario[],
  languageProbe?: NonNullable<LiveManifest["matrix"]>["languageProbe"],
): LiveCaseDefinition[] =>
  targets.flatMap((target) => {
    const usage = new Map<LanguageId, number>();
    const scenarioCases = scenarios.flatMap((scenario) => {
      const override = target.scenarioOverrides?.[scenario.scenario];
      if (override?.enabled === false) return [];
      const language =
        override?.language ?? selectScenarioLanguage(target, scenario, usage);
      usage.set(language, (usage.get(language) ?? 0) + 1);
      const sourceFile =
        override?.sourceFile ??
        (scenario.scenario === "accepted"
          ? target.acceptedSourceFile
          : scenario.sourceFiles[language]);
      if (!sourceFile) {
        throw new Error(
          `Matrix case ${target.id}-${scenario.id} has no ${language} source.`,
        );
      }
      return [
        {
          id: `${target.id}-${scenario.id}`,
          target: target.id,
          oj: target.oj,
          problem: override?.problem ?? target.problem,
          language,
          sourceFile,
          expected: override?.expected ?? scenario.expected,
          scenario: scenario.scenario,
          submissionIntervalMs: target.submissionIntervalMs,
          notes:
            override?.notes ??
            [target.notes, scenario.notes].filter(Boolean).join(" "),
        },
      ];
    });
    const coveredLanguages = new Set(
      scenarioCases
        .filter(providesLanguageEvidence)
        .map((item) => item.language),
    );
    const probeCases = languageProbe
      ? target.languages
          .filter((language) => !coveredLanguages.has(language))
          .map((language) => {
            const sourceFile = languageProbe.sourceFiles[language];
            if (!sourceFile) {
              throw new Error(
                `Language probe has no ${language} source for ${target.id}.`,
              );
            }
            return {
              id: `${target.id}-language-${language}`,
              target: target.id,
              oj: target.oj,
              problem: target.problem,
              language,
              sourceFile,
              expected: languageProbe.expected,
              scenario: languageProbe.scenario,
              submissionIntervalMs: target.submissionIntervalMs,
              notes: [
                target.notes,
                languageProbe.notes,
                "The page language list is still checked before Submit to detect catalog drift.",
              ]
                .filter(Boolean)
                .join(" "),
            };
          })
      : [];
    return compactMatrixCoverage([...scenarioCases, ...probeCases]);
  });

const providesLanguageEvidence = (item: LiveCase): boolean =>
  item.scenario !== "compilation_error" && !item.expected.includes("CE");

const compactMatrixCoverage = (cases: LiveCase[]): LiveCase[] => {
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  const keys = cases.map((item) => {
    assertCase(item, ids);
    const result = `result:${JSON.stringify([
      item.problem.url,
      item.problem.id,
      item.problem.contestId,
      item.problem.index,
      [...new Set(item.expected)].sort(),
    ])}`;
    // CE cannot prove that the requested language was actually selected.
    const coverage = providesLanguageEvidence(item)
      ? [result, `language:${item.language}`]
      : [result];
    for (const key of coverage) counts.set(key, (counts.get(key) ?? 0) + 1);
    return coverage;
  });
  const retained = cases.map(() => true);
  // Prefer the earlier representative without reassigning surviving case languages.
  for (let index = cases.length - 1; index >= 0; index -= 1) {
    if (!keys[index].every((key) => (counts.get(key) ?? 0) > 1)) continue;
    retained[index] = false;
    for (const key of keys[index]) counts.set(key, (counts.get(key) ?? 0) - 1);
  }
  return cases.filter((_item, index) => retained[index]);
};

const selectScenarioLanguage = (
  target: LiveMatrixTarget,
  scenario: LiveMatrixScenario,
  usage: Map<LanguageId, number>,
): LanguageId => {
  if (scenario.scenario === "accepted") {
    const language = languageFromFileName(target.acceptedSourceFile);
    if (language && target.languages.includes(language)) return language;
    throw new Error(
      `Matrix target ${target.id} accepted source does not match a supported language.`,
    );
  }
  const available = (Object.keys(scenario.sourceFiles) as LanguageId[]).filter(
    (language) => target.languages.includes(language),
  );
  if (available.length === 0) {
    throw new Error(
      `Matrix case ${target.id}-${scenario.id} has no supported language source.`,
    );
  }
  const previouslyCovered = available.filter((language) => usage.has(language));
  const uncovered = available.filter((language) => !usage.has(language));
  const pool =
    scenario.scenario === "compilation_error" && previouslyCovered.length > 0
      ? previouslyCovered
      : uncovered.length > 0
        ? uncovered
        : available;
  return pool.reduce((best, language) =>
    (usage.get(language) ?? 0) < (usage.get(best) ?? 0) ? language : best,
  );
};

const expandLanguages = (item: LiveCaseDefinition): LiveCase[] => {
  if (item.language !== "each-supported") return [item];
  return (Object.entries(item.sourceFiles) as Array<[LanguageId, string]>).map(
    ([language, sourceFile]) => {
      const { sourceFiles: _sourceFiles, ...base } = item;
      return {
        ...base,
        id: `${item.id}-${language}`,
        language,
        sourceFile,
      };
    },
  );
};

const assertPositive = (
  value: number | undefined,
  field: string,
  allowZero = false,
): void => {
  if (
    value !== undefined &&
    (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0))
  ) {
    throw new Error(`${field} must be a positive finite number.`);
  }
};
