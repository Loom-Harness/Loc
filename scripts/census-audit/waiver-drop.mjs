#!/usr/bin/env node
// Waiver-drop mutation: is each census waiver load-bearing?
//
// For every object literal in a census file (or a data file a census imports)
// that carries a `standing:` or `deferred:` waiver, take it away and run the
// census.  A load-bearing waiver turns the census red.  A waiver whose removal
// leaves the census green is stale, or the census never reaches the site it
// waives — either way the row is not doing what it claims.
//
// Two removals are tried, because a waiver is spelled two ways:
//   entry  delete the whole entry (a map property or an array element) — the
//          shape of a site-keyed waiver map;
//   strip  delete only the waiver fields (standing, deferred, reviewUntil,
//          blockedBy, mission) — the shape of a test row that carries its own
//          "known to fail" note.
// The site counts as hollow only when it stays green under both.
//
// Run it in a throwaway worktree: it rewrites files in place and restores each
// one from the copy it read, never from git.
//
//   node scripts/census-audit/waiver-drop.mjs [--only <path-substring>] [--json FILE]

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const only = opt("only", "");
const jsonOut = opt("json", "");
const ROOT = process.cwd();

const WAIVER_KEYS = new Set(["standing", "deferred"]);
const WAIVER_META = new Set(["standing", "deferred", "reviewUntil", "blockedBy", "mission"]);
/** Production files whose deferral tables a census reads. */
const SRC_TABLES = ["src/ir/plan/promises.ts", "src/util/reserved-type-names.ts"];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "fixtures" || name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|mts|mjs)$/.test(name)) out.push(relative(ROOT, p));
  }
  return out;
}

const propName = (p) =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined;

/** Every waiver object in a file, with the two text edits that remove it. */
export function waiverSites(file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const sites = [];
  // A waiver factory (`const versioned = (what) => ({ deferred: … })`) is a
  // template, not a site; each call to it in an entry position is a site.
  const factories = new Map();
  // A named waiver (`const OUTBOX: Waiver = { deferred: … }`) is a template too;
  // each identifier reference to it in an entry position is a site.
  const named = new Map();
  const noteFactory = (name, fn) => {
    const m = fn.getText(sf).match(/\b(standing|deferred):/);
    if (m) factories.set(name, { fn, kind: m[1] });
  };
  const collect = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    )
      noteFactory(node.name.text, node.initializer);
    if (ts.isFunctionDeclaration(node) && node.name) noteFactory(node.name.text, node);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      let init = node.initializer;
      while (ts.isAsExpression(init) || ts.isSatisfiesExpression?.(init)) init = init.expression;
      if (ts.isObjectLiteralExpression(init)) {
        const k = init.properties
          .filter(ts.isPropertyAssignment)
          .map(propName)
          .find((n) => WAIVER_KEYS.has(n));
        if (k) named.set(node.name.text, { obj: init, kind: k });
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);
  const inFactory = (node) => {
    for (let n = node.parent; n; n = n.parent)
      for (const f of factories.values()) if (f.fn === n) return true;
    for (const w of named.values()) if (w.obj === node) return true;
    return false;
  };
  const visit = (node) => {
    const ref =
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      factories.has(node.expression.text)
        ? factories.get(node.expression.text).kind
        : ts.isIdentifier(node) && named.has(node.text) && !ts.isVariableDeclaration(node.parent)
          ? named.get(node.text).kind
          : undefined;
    if (ref) {
      let holder = node;
      while (ts.isAsExpression(holder.parent)) holder = holder.parent;
      const parent = holder.parent;
      let entry;
      if (ts.isPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent))
        entry = cut(text, parent);
      else if (ts.isArrayLiteralExpression(parent)) entry = cut(text, holder);
      if (entry !== undefined) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        const key = ts.isPropertyAssignment(parent) ? propName(parent) : undefined;
        sites.push({
          file,
          line,
          kind: ref,
          key,
          entry,
          strip: undefined,
        });
      }
    }
    if (ts.isObjectLiteralExpression(node) && !inFactory(node)) {
      const props = node.properties.filter(ts.isPropertyAssignment);
      const waiver = props.find((p) => WAIVER_KEYS.has(propName(p)));
      if (waiver) {
        const kind = propName(waiver);
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        // entry: the property or array element that holds this object.
        let holder = node;
        while (ts.isAsExpression(holder.parent) || ts.isSatisfiesExpression?.(holder.parent))
          holder = holder.parent;
        const parent = holder.parent;
        let entry;
        if (ts.isPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent))
          entry = cut(text, parent);
        else if (ts.isArrayLiteralExpression(parent)) entry = cut(text, holder);
        // strip: the waiver fields alone, when the object carries anything else.
        const rest = props.filter((p) => !WAIVER_META.has(propName(p)));
        let strip;
        if (rest.length || node.properties.length > props.length) {
          let t = text;
          for (const p of [...props].reverse()) if (WAIVER_META.has(propName(p))) t = cut(t, p);
          strip = t;
        }
        const key = ts.isPropertyAssignment(parent) ? propName(parent) : undefined;
        sites.push({ file, line, kind, key, entry, strip });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return sites;
}

/** The text with `node` and its trailing comma removed. */
function cut(text, node) {
  const start = node.getFullStart();
  let end = node.getEnd();
  const after = text.slice(end).match(/^\s*,/);
  if (after) end += after[0].length;
  return text.slice(0, start) + text.slice(end);
}

/** The census test files that exercise `file`. */
const importRe = (file) => {
  const base = file
    .split("/")
    .pop()
    .replace(/\.(ts|mts|mjs)$/, "");
  return new RegExp(`from\\s+["'][^"']*/${base.replace(/[.]/g, "\\.")}(\\.js|\\.mjs|\\.ts)?["']`);
};

/** The census test files that exercise `file`: its test importers, or, for a
 *  data file a helper module re-exports, the test importers of that helper. */
function runnersFor(file, testFiles, helperFiles) {
  if (/\.test\.(ts|mts)$/.test(file)) return [file];
  const re = importRe(file);
  let importers = testFiles.filter((t) => re.test(readFileSync(t, "utf8")));
  if (!importers.length)
    for (const h of helperFiles.filter((h) => h !== file && re.test(readFileSync(h, "utf8")))) {
      const hre = importRe(h);
      importers.push(...testFiles.filter((t) => hre.test(readFileSync(t, "utf8"))));
    }
  importers = [...new Set(importers)];
  const gates = importers.filter((t) =>
    /census|ratchet|fence|register|waiver|coverage|reserved|promise/.test(t),
  );
  return (gates.length ? gates : importers).slice(0, 4);
}

function run(runners) {
  try {
    execFileSync("npx", ["vitest", "run", "--reporter=dot", "--testTimeout=120000", ...runners], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 600_000,
      env: { ...process.env, LOOM_CENSUS_ONLINE: "" },
    });
    return { green: true };
  } catch (e) {
    const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.replace(
      new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"),
      "",
    );
    const first = out.match(/FAIL\s+.*?>\s*(.+)/)?.[1]?.trim();
    return { green: false, timedOut: e.signal === "SIGTERM", first };
  }
}

function pick(s) {
  return { file: s.file, line: s.line, kind: s.kind, key: s.key };
}

/** Mutating files in the checkout you work in would race your own edits and
 *  leave a waiver missing if the run is killed: refuse unless this is a linked
 *  worktree (`git worktree add --detach <dir> HEAD`). */
function assertWorktree() {
  const git = (a) =>
    execFileSync("git", ["rev-parse", "--path-format=absolute", a], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim();
  if (git("--git-dir") === git("--git-common-dir") && !args.includes("--in-place")) {
    console.error(
      "waiver-drop rewrites files in place: run it in a linked worktree (or pass --in-place)",
    );
    process.exit(2);
  }
}

function main() {
  assertWorktree();
  const testFiles = walk("test").filter((f) => /\.test\.(ts|mts)$/.test(f));
  const helperFiles = walk("test").filter((f) => !/\.test\.(ts|mts)$/.test(f));
  const candidates = [...walk("test"), ...SRC_TABLES].filter((f) => {
    if (only && !f.includes(only)) return false;
    return /\b(standing|deferred):/.test(readFileSync(f, "utf8"));
  });

  const results = [];
  for (const file of candidates) {
    const original = readFileSync(file, "utf8");
    const sites = waiverSites(file, original);
    if (!sites.length) continue;
    const runners = runnersFor(file, testFiles, helperFiles);
    if (!runners.length) {
      for (const s of sites) results.push({ ...pick(s), verdict: "no-runner" });
      continue;
    }
    const base = run(runners);
    if (!base.green) {
      for (const s of sites)
        results.push({ ...pick(s), runners, verdict: "baseline-red", first: base.first });
      console.error(`${file}: baseline red (${base.first ?? "?"}), skipped`);
      continue;
    }
    for (const s of sites) {
      const r = { ...pick(s), runners };
      try {
        if (s.entry !== undefined) {
          writeFileSync(file, s.entry);
          const e = run(runners);
          r.entry = e.green ? "green" : "red";
          r.first = e.first;
        }
        if ((r.entry === undefined || r.entry === "green") && s.strip !== undefined) {
          writeFileSync(file, s.strip);
          const e = run(runners);
          r.strip = e.green ? "green" : "red";
          r.first ??= e.first;
        }
      } finally {
        writeFileSync(file, original);
      }
      r.verdict =
        r.entry === "red" || r.strip === "red"
          ? "load-bearing"
          : r.entry || r.strip
            ? "hollow"
            : "unremovable";
      results.push(r);
      console.error(
        `${r.verdict.padEnd(12)} ${file}:${s.line} ${s.kind}${s.key ? ` ${s.key}` : ""}`,
      );
    }
  }

  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 2));
  const by = (k) => results.filter((r) => r.verdict === k).length;
  console.log(
    `${results.length} waivers: ${by("load-bearing")} load-bearing, ${by("hollow")} hollow, ` +
      `${by("unremovable")} unremovable, ${by("baseline-red")} baseline-red, ${by("no-runner")} no runner`,
  );
  for (const r of results.filter((x) => x.verdict !== "load-bearing"))
    console.log(`${r.verdict}\t${r.kind}\t${r.file}:${r.line}${r.key ? `\t${r.key}` : ""}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
