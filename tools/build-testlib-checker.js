const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "../packages/vscode/native");
const revision = "1e4e8a24c79c6bad3becbdb5a332ffc352b7d5dd";
const target = path.join(root, "win32-x64/testlib-checker.exe");
const manifest = path.join(root, "win32-x64/testlib-checker.build.json");
const names = [
  "testlib/driver.cpp",
  "testlib/upstream/testlib.h",
  ...["lcmp", "wcmp", "ncmp", "nyesno", "rcmp4", "rcmp6", "rcmp9"].map(
    (name) => `testlib/upstream/checkers/${name}.cpp`,
  ),
];
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const sources = Object.fromEntries(
  names.map((name) => [name, hash(fs.readFileSync(path.join(root, name)))]),
);
const sourceSha256 = hash(JSON.stringify(sources));
// GCC 13.2 -Os miscompiles this upstream revision's floating comparisons.
// Keep the original sources and use the verified unoptimized build instead.
const flags = [
  "-std=c++17",
  "-O0",
  "-s",
  "-municode",
  "-static-libgcc",
  "-static-libstdc++",
  "-Wl,--no-insert-timestamp",
  "-Itestlib/upstream",
];
const recordedFlags = [
  ...flags,
  "-ffile-prefix-map=<build-root>=.",
  "-fmacro-prefix-map=<build-root>=.",
];
if (fs.existsSync(target) && fs.existsSync(manifest)) {
  const previous = JSON.parse(fs.readFileSync(manifest, "utf8"));
  if (
    previous.sourceSha256 === sourceSha256 &&
    previous.binarySha256 === hash(fs.readFileSync(target)) &&
    JSON.stringify(previous.flags) === JSON.stringify(recordedFlags)
  ) {
    console.log("Verified bundled Windows testlib checker.");
    process.exit(0);
  }
}
if (process.platform !== "win32")
  throw new Error(
    "Rebuild the Windows testlib checker on Windows with EXCPH_NATIVE_CXX pointing to MinGW-w64 G++.",
  );
fs.mkdirSync(path.dirname(target), { recursive: true });
const staging = path.join(root, "win32-x64/testlib-checker.build.exe");
const compiler = process.env.EXCPH_NATIVE_CXX || "g++";
execFileSync(
  compiler,
  [
    "testlib/driver.cpp",
    "-o",
    "win32-x64/testlib-checker.build.exe",
    ...flags,
    `-ffile-prefix-map=${root}=.`,
    `-fmacro-prefix-map=${root}=.`,
  ],
  { cwd: root, stdio: "inherit", windowsHide: true },
);
fs.renameSync(staging, target);
fs.writeFileSync(
  manifest,
  JSON.stringify(
    {
      revision,
      sourceSha256,
      sources,
      binarySha256: hash(fs.readFileSync(target)),
      compiler: execFileSync(compiler, ["--version"], {
        encoding: "utf8",
        windowsHide: true,
      }).split(/\r?\n/)[0],
      flags: recordedFlags,
    },
    null,
    2,
  ) + "\n",
);
console.log("Built Windows testlib checker.");
