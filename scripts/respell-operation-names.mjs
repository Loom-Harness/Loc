// Respell references to a scaffolded handler or request record of a multi-word
// operation, which is named by the operation alone while that is unambiguous:
// `send Sales.AddLineOrder` → `send Sales.AddLine`, `api.sales.addLineOrder` →
// `api.sales.addLine`.
//
//   node scripts/respell-operation-names.mjs [--check]
//
// The operations of a file are the ones its own aggregates declare.  A name the
// file declares itself stays, as do hook and schema names that only contain it.
// `--check` lists what would change and exits 1 if anything would.  Safe to
// re-run.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const check = process.argv.includes("--check");
const files = execFileSync(
  "git",
  [
    "ls-files",
    "*.ddd",
    "*.ddd.txt",
    "test/**/*.ts",
    "test/**/*.mjs",
    "docs/**/*.md",
    "web/src/**/*.ts",
  ],
  { encoding: "utf8", maxBuffer: 1 << 26 },
)
  .split("\n")
  .filter(Boolean);

const upper = (s) => s[0].toUpperCase() + s.slice(1);
const lower = (s) => s[0].toLowerCase() + s.slice(1);
const isMultiWord = (s) => /[a-z0-9][A-Z]|_[A-Za-z0-9]/.test(s);

/** The `(aggregate, public operation)` pairs a text declares. */
function operationsIn(text) {
  const out = [];
  for (const head of text.matchAll(/\baggregate\s+([A-Z]\w*)[^{\n]*\{/g)) {
    let depth = 1;
    let at = head.index + head[0].length;
    const from = at;
    while (at < text.length && depth > 0) {
      if (text[at] === "{") depth++;
      else if (text[at] === "}") depth--;
      at++;
    }
    for (const op of text.slice(from, at).matchAll(/(private\s+)?\boperation\s+([a-z]\w*)\s*\(/g)) {
      if (!op[1]) out.push({ agg: head[1], op: op[2] });
    }
  }
  return out;
}

const changed = [];
for (const file of files) {
  const before = readFileSync(file, "utf8");
  const pairs = operationsIn(before);
  let after = before;
  for (const { agg, op } of pairs) {
    if (!isMultiWord(op)) continue;
    const short = upper(op);
    const long = `${short}${agg}`;
    const clash =
      pairs.some((p) => p.agg !== agg && (p.op === op || `${upper(p.op)}${p.agg}` === short)) ||
      new RegExp(
        `\\b(?:command|query|event|commandHandler|queryHandler|workflow|aggregate|valueobject|payload)\\s+${short}\\b(?!\\s*\\(\\w+:\\s*${short}\\b)`,
      ).test(before);
    // A handler or record the author declared under the long name is theirs.
    const own = new RegExp(
      `\\b(?:command|query|commandHandler|queryHandler)\\s+${long}\\s*[({]`,
    ).test(before);
    if (clash || own) continue;
    after = after
      .replace(new RegExp(`\\b${long}\\b`, "g"), short)
      .replace(new RegExp(`(?<=\\.)${lower(long)}\\b`, "g"), lower(short));
  }
  if (after === before) continue;
  changed.push(file);
  if (!check) writeFileSync(file, after);
}
const code = changed.filter((f) => f.endsWith(".ts"));
if (!check && code.length > 0) execFileSync("npx", ["biome", "format", "--write", ...code]);
console.log(changed.join("\n"));
console.log(`${changed.length} file(s) ${check ? "would change" : "changed"}`);
if (check && changed.length > 0) process.exit(1);
