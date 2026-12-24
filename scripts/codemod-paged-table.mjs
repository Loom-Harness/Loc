#!/usr/bin/env node
// Writes the paged form of every hand-written `Table` over a paged read, by
// applying the fix hint of `loom.table-paged-read` until none is left.  The
// repair is the editor's quick fix (`src/language/paged-table.ts`); this script
// only runs it over files.
//
// Usage:  npm run build && node scripts/codemod-paged-table.mjs [--dry-run] <file>…
//
// Files handled: `.ddd` and `.ddd.txt` (the whole file), `.ts` / `.mts` / `.mjs`
// (every template literal without `${…}`), and `.md` (every fenced block).  A
// source that has a flagged table with no fix (it carries `filter:`), or an
// interpolated literal that spells a table over a list read, is reported; exit
// code 2 when anything was.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CODE = "loom.table-paged-read";
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "out", "api", "index.js");
const { applyPatches, validate } = await import(pathToFileURL(out).href);

/** `source` in paged form, and how many flagged tables have no fix. */
async function rewrite(source) {
  if (!/\bTable\s*\{/.test(source) || !/\bQueryView\b/.test(source)) return { source, left: 0 };
  for (;;) {
    const flagged = (await validate(source)).diagnostics.filter((d) => d.code === CODE);
    const patch = flagged.find((d) => d.fixHint)?.fixHint.patch;
    if (!patch) return { source, left: flagged.length };
    const result = await applyPatches(source, [patch]);
    if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("\n"));
    source = result.text;
  }
}

const cook = (raw) => raw.replace(/\\([\\`$])/g, "$1");
const escape = (text) => text.replace(/[\\`]|\$(?=\{)/g, "\\$&");

async function rewriteAll(text, pattern, decode, encode, report) {
  let next = "";
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    const body = m[1];
    const start = m.index + m[0].indexOf(body, 1);
    const source = decode(body);
    if (/(?<!\\)\$\{/.test(body) || encode(source) !== body) {
      if (/\brows:\s*\w+\s*[,\n]/.test(body) && /\.(all|list\w+)\b/.test(body)) report(start);
      continue;
    }
    const done = await rewrite(source);
    if (done.left > 0) report(start);
    next += text.slice(at, start) + encode(done.source);
    at = start + body.length;
  }
  return next + text.slice(at);
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
let reported = 0;
for (const file of args.filter((a) => a !== "--dry-run")) {
  const text = fs.readFileSync(file, "utf8");
  const report = (offset) => {
    reported++;
    console.log(`by hand  ${file}:${text.slice(0, offset).split("\n").length}`);
  };
  let next;
  if (/\.ddd(\.txt)?$/.test(file)) {
    const done = await rewrite(text);
    if (done.left > 0) report(0);
    next = done.source;
  } else if (file.endsWith(".md")) {
    const same = (s) => s;
    next = await rewriteAll(text, /```\w*\n([\s\S]*?)```/g, same, same, report);
  } else {
    next = await rewriteAll(text, /`((?:\\.|[^`\\])*)`/g, cook, escape, report);
  }
  if (next === text) continue;
  console.log(`${dryRun ? "would write" : "wrote"}  ${file}`);
  if (!dryRun) fs.writeFileSync(file, next);
}
process.exitCode = reported > 0 ? 2 : 0;
