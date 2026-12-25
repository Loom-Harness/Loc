// Respell references to the scaffolded request records, which are named like
// their handlers: `send Sales.CancelOrderCommand` → `send Sales.CancelOrder`,
// `GetOrderByIdQuery` → `GetOrderById`.
//
//   node scripts/respell-record-names.mjs [--check]
//
// Rewrites the places a model refers to a record — `send`, `httpStatus` and a
// handler's parameter type — in every tracked file.  A name the file declares
// itself (`command ShipCommand { … }`) is the author's and stays.  `--check`
// lists what would change and exits 1 if anything would.  Safe to re-run.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const check = process.argv.includes("--check");
const files = execFileSync(
  "git",
  ["ls-files", "*.ddd", "*.ddd.txt", "test/**/*.ts", "docs/**/*.md", "web/src/**/*.ts"],
  { encoding: "utf8", maxBuffer: 1 << 26 },
)
  .split("\n")
  .filter(Boolean);

const NAME = "[A-Z]\\w*?(?:Command|Query)";
const REFERENCES = [
  new RegExp(`\\b(send\\s+(?:\\w+\\.)?)(${NAME})\\b`, "g"),
  new RegExp(`\\b(httpStatus\\s+)(${NAME})\\b`, "g"),
  new RegExp(`\\b((?:command|query)Handler\\s+\\w+\\(\\w+:\\s*)(${NAME})\\b`, "g"),
];
const DECLARED = new RegExp(`(?<![\\w.])(?:command|query)\\s+(${NAME})\\s*\\{`, "g");

const changed = [];
for (const file of files) {
  const before = readFileSync(file, "utf8");
  const own = new Set([...before.matchAll(DECLARED)].map((m) => m[1]));
  let after = before;
  for (const pattern of REFERENCES) {
    after = after.replace(pattern, (all, lead, name) =>
      own.has(name) ? all : `${lead}${name.replace(/(Command|Query)$/, "")}`,
    );
  }
  if (after === before) continue;
  changed.push(file);
  if (!check) writeFileSync(file, after);
}
// A shorter name can let a line fit again, so the formatter runs over what changed.
const code = changed.filter((f) => f.endsWith(".ts"));
if (!check && code.length > 0) execFileSync("npx", ["biome", "format", "--write", ...code]);
console.log(changed.join("\n"));
console.log(`${changed.length} file(s) ${check ? "would change" : "changed"}`);
if (check && changed.length > 0) process.exit(1);
