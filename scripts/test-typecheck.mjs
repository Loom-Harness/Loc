#!/usr/bin/env node
// Typecheck gate for `test/`.
//
// `tsconfig.json` excludes `test/`, and nothing else covers it: `npm run build`
// compiles `src/**`, and `biome ci .` is a linter.  So none of the ~2,000 files
// under `test/` were typechecked by any gate — which meant a `Record<Union, …>`
// written in a test to prove exhaustiveness proved nothing, because no compiler
// ever read it.  Three separate packets tripped over that independently.
//
// HISTORY.  This landed as a shrink-only RATCHET, because a bare `--noEmit`
// step could not: there were 768 errors over 219 files, so adding one would
// have made every PR red.  `test-typecheck-baseline.json` pinned each file's
// count and the number could only go down.  M-T9.50 drained it to zero
// (wave C4, packet 4b), the baseline file is gone, and this is now what the
// ratchet existed to become: **any error fails**.
//
// SCOPE.  Three populations, all required to be clean:
//
//   - `test/**` — the point of the gate.
//   - `kit/**`  — the runtime source generated projects ship, with its tests,
//                 each kit in its own project.
//   - `src/**`  — compiled by `npm run build` already, but the test project
//                 pulls it in under different options (module resolution, lib),
//                 so a regression could surface only here and would otherwise
//                 be blamed on a test file.  Reported separately for that
//                 reason.
//
// `web/**` is deliberately NOT in scope.  It is a separate package with its own
// `tsconfig.json` (`moduleResolution: Bundler`) and its own dependencies; the
// playground tests import from it, so its files land in this program, but
// compiling them under the toolchain's `Node16` settings reports hundreds of
// resolution artifacts that mean nothing.  `web`'s own `npx tsc -b` gates it
// (`test.yml`'s lint job runs it right after this step).
//
// What `tsconfig.test.json` excludes is documented there: in every case it is
// source this project does not compile, because the suite copies it into a
// GENERATED project that builds it with its own toolchain.
//
// FAIL CLOSED.  A type error is one shape of output; everything else means the
// projects were not checked: a config error stops `tsc` before it reads a file, a
// killed `tsc` prints nothing.  So a line this script does not recognise fails
// the gate, and so does a non-zero exit that reports no diagnostic.
//
// Usage:  node scripts/test-typecheck.mjs

import { spawnSync } from "node:child_process";

const PROJECTS = [
  "tsconfig.test.json",
  "kit/node/tsconfig.json",
  "kit/react/tsconfig.json",
  "test/kit/tsconfig.react.json",
];

/** A diagnostic in a file, by the tree it is under. */
const DIAGNOSTIC = /^(test|kit|src|web)\/[^(]+\(\d+,\d+\): error TS\d+: /;

const testErrors = [];
const srcErrors = [];
/** Why a project counts as not checked. */
const unchecked = [];

for (const project of PROJECTS) {
  const run = spawnSync("npx", ["tsc", "-p", project, "--noEmit", "--pretty", "false"], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (run.error) {
    unchecked.push(`${project}: tsc did not run (${run.error.message})`);
    continue;
  }
  let diagnostics = 0;
  const unknown = [];
  for (const line of `${run.stdout}\n${run.stderr}`.split("\n")) {
    const tree = DIAGNOSTIC.exec(line)?.[1];
    if (tree) {
      diagnostics++;
      if (tree === "src") srcErrors.push(line);
      else if (tree !== "web") testErrors.push(line);
    } else if (line.trim() !== "" && !(diagnostics > 0 && /^\s/.test(line))) {
      // An indented line continues the diagnostic above it.
      unknown.push(line);
    }
  }
  if (unknown.length > 0) {
    unchecked.push(
      `${project}: output this gate does not recognise:\n${unknown
        .slice(0, 10)
        .map((l) => `    ${l}`)
        .join("\n")}`,
    );
  }
  if (run.signal) unchecked.push(`${project}: tsc was killed by ${run.signal}`);
  else if (run.status !== 0 && diagnostics === 0) {
    unchecked.push(`${project}: tsc exited ${run.status} and reported no type error`);
  }
}

const failures = [];

if (unchecked.length > 0) {
  failures.push(`typecheck did not run:\n\n  ${unchecked.join("\n  ")}`);
}

const report = (label, lines) =>
  `${lines.length} error(s) under ${label}:\n${lines
    .slice(0, 25)
    .map((l) => `    ${l}`)
    .join("\n")}${lines.length > 25 ? `\n    … and ${lines.length - 25} more` : ""}`;

if (testErrors.length > 0) {
  failures.push(
    `${report("test/ and kit/", testErrors)}\n\n  Fix the types, not the test.  The drain (M-T9.50) ` +
      `replaced the partial-object casts with typed fixture builders in\n  ` +
      `\`test/_helpers/ir-builders.ts\`, \`ast.ts\` and \`diagnostics.ts\` — reach for those ` +
      `before writing a new \`as unknown as X\`.`,
  );
}
if (srcErrors.length > 0) {
  failures.push(`${report("src/", srcErrors)}\n\n  src/ must stay clean in the test project too.`);
}

if (failures.length > 0) {
  console.error(`\ntest/ typecheck gate FAILED\n\n${failures.join("\n\n")}\n`);
  process.exit(1);
}
console.log("test/ typecheck gate OK — test/, kit/ and src/ are clean.");
