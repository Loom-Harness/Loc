#!/usr/bin/env node
// `sensitive(pii) of patient` → `sensitive(pii)` (#9008): the clause no longer
// says whose data a field is.  A change of text only, so it runs before or
// after any other step of the pass and needs no grammar.
//
// `sensitive(…) of <word>` is no TypeScript and no prose but a model's, so a
// whole file is one text whatever its kind.  An `of` whose word comes from
// outside the text (`of ${…}`), or that follows the clause in another string,
// is listed and left to a person.
//
// Usage:  node scripts/codemod-sensitive-of.mjs [--dry-run] <file>…
// Prints `write <file>` or `same <file>` for each; exits 2 when it listed one.

import * as fs from "node:fs";

const TAGS = String.raw`\bsensitive\s*\((?:[^()$]|\$\{[^{}]*\})*\)`;
const CLAUSE = new RegExp(`(${TAGS})\\s+of\\s+[A-Za-z_]\\w*\\b`, "g");
const UNREAD = new RegExp(`${TAGS}\\s*(?:["'\`]\\s*\\+\\s*["'\`]\\s*of\\b|of\\s+\\$)`, "g");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
for (const file of args.filter((a) => !a.startsWith("--"))) {
  const text = fs.readFileSync(file, "utf8");
  const next = text.replace(CLAUSE, "$1");
  if (next !== text && !dryRun) fs.writeFileSync(file, next);
  console.log(`${next === text ? "same" : "write"} ${file}`);
  for (const m of next.matchAll(UNREAD)) {
    console.log(`    ${next.slice(0, m.index).split("\n").length}: read by hand: ${m[0]}`);
    process.exitCode = 2;
  }
}
