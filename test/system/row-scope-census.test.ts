// Row-scope census: no emitter composes an authorization predicate itself.
//
// Who may read or write which rows is ONE plan fact, `rowScope` /
// `composeRowScope` (`src/ir/plan/row-scope.ts`).  A backend renders it; it
// never assembles the predicate from the pieces — the read restrictions, the
// `policy {}` rules, the stored floor — because two backends assembling it
// differently is a row one of them leaks.  Two rules, over every file under
// `src/generator/` and `src/platform/`:
//
//   composer — a call of `readScopeFor(…)`: the per-restriction list a backend
//              ANDs together itself.  The backends' readers swap onto
//              `rowScope` one packet at a time; each reader still on it is a
//              DEFERRED waiver that expires.
//   inputs   — a read of the composition's inputs (`policyRowRules`,
//              `policyReadLevels`, `policyWriteLevels`, `policyDenies`,
//              `tenancyFloor`).  No waiver: an emitter has no business with
//              them.
//
// Waivers ratchet: a file that no longer calls `readScopeFor` fails until its
// waiver is deleted, and a deferral fails once its `reviewUntil` passes or is
// parked more than MAX_DEFERRAL_DAYS out.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");
const SCANNED = ["src/generator", "src/platform"];

const COMPOSER = /\breadScopeFor\s*\(/;
const INPUTS = /\b(policyRowRules|policyReadLevels|policyWriteLevels|policyDenies|tenancyFloor)\b/;

/** A deferral may not be parked further out than this. */
const MAX_DEFERRAL_DAYS = 180;

type Waiver = { deferred: string; reviewUntil: string };

const swap = (backend: string): Waiver => ({
  deferred: `the ${backend} row-scope packet (#6360) renders \`rowScope\` here instead of composing the read restrictions itself`,
  reviewUntil: "2027-02-28",
});

/** `file` → its waiver for the `composer` rule. */
const WAIVERS: Readonly<Record<string, Waiver>> = {
  "src/generator/typescript/repository-find-predicate.ts": swap("node"),
  "src/generator/typescript/repository-save-builder.ts": swap("node"),
  "src/generator/typescript/emit/mikroorm-schema-filters.ts": swap("node"),
  "src/platform/hono/shared/projection-query-routes-builder.ts": swap("node"),
  "src/generator/dotnet/emit/dapper-scope.ts": swap(".NET"),
  "src/generator/dotnet/emit/efcore.ts": swap(".NET"),
  "src/generator/java/capability-filter.ts": swap("Java"),
  "src/generator/python/read-scope-builder.ts": swap("Python"),
  "src/generator/python/repository-builder.ts": swap("Python"),
  "src/generator/elixir/vanilla/read-scope-emit.ts": swap("Elixir"),
};

/** The waiver count may only fall: a swap deletes its waiver and lowers this. */
const WAIVER_CEILING = 10;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

/** The file's text with line and block comments blanked, so prose naming a
 *  function is not a call of it. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const FILES = SCANNED.flatMap(sourceFiles);

function waiverProblem(w: Waiver, today: Date): string {
  if (w.deferred.trim() === "") return "a deferral needs a reason";
  const due = Date.parse(`${w.reviewUntil}T23:59:59Z`);
  if (Number.isNaN(due)) return `reviewUntil "${w.reviewUntil}" is not a date`;
  if (due < today.getTime()) return `the deferral expired on ${w.reviewUntil}`;
  if ((due - today.getTime()) / 86_400_000 > MAX_DEFERRAL_DAYS) {
    return `reviewUntil ${w.reviewUntil} is past the ${MAX_DEFERRAL_DAYS}-day cap`;
  }
  return "";
}

describe("row-scope census: emitters render rowScope, never compose it", () => {
  it("scans the emitters", () => {
    expectReach("emitter source files", FILES.length, 100);
  });

  it("composer: no emitter calls readScopeFor outside a live waiver", () => {
    const offenders = FILES.filter((f) => COMPOSER.test(code(f)) && !Object.hasOwn(WAIVERS, f));
    expect(
      offenders,
      "render `composeRowScope(rowScope(…))` (src/ir/plan/row-scope.ts) instead of composing the read restrictions",
    ).toEqual([]);
  });

  it("inputs: no emitter reads the composition's inputs", () => {
    const offenders = FILES.filter((f) => INPUTS.test(code(f)));
    expect(offenders, "read `rowScope(…)`, not the policy rules or the stored floor").toEqual([]);
  });

  it("waivers ratchet: each names a file that still calls readScopeFor", () => {
    const stale = Object.keys(WAIVERS).filter(
      (f) => !fs.existsSync(path.join(ROOT, f)) || !COMPOSER.test(code(f)),
    );
    expect(stale, "delete the waiver of a file that renders rowScope now").toEqual([]);
  });

  it("waivers expire and stay under the ceiling", () => {
    const today = new Date();
    const problems = Object.entries(WAIVERS)
      .map(([f, w]) => [f, waiverProblem(w, today)] as const)
      .filter(([, p]) => p !== "")
      .map(([f, p]) => `${f}: ${p}`);
    expect(problems).toEqual([]);
    expect(Object.keys(WAIVERS).length).toBeLessThanOrEqual(WAIVER_CEILING);
  });
});
