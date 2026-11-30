// Row-scope census: no emitter composes an authorization predicate itself.
//
// Who may read or write which rows is ONE plan fact, `rowScope` /
// `composeRowScope` (`src/ir/plan/row-scope.ts`).  A backend renders it; it
// never assembles the predicate from the pieces — the read restrictions, the
// `policy {}` rules, the stored floor — because two backends assembling it
// differently is a row one of them leaks.  Two rules, over every file under
// `src/generator/` and `src/platform/`:
//
//   composer — a call of `readScopeFor(…)`: the read restrictions derived
//              outside the plan fact.  A reader that needs them one at a time
//              takes `rowScopeRestrictions` / `rowScopeDiscriminator` from the
//              plan fact instead.  The backends' readers swap one packet at a
//              time; each reader still on it is a DEFERRED waiver that expires.
//   direct   — a read of the stored fields the fact is built from
//              (`contextFilters`, `contextFilterOrigins`, `contextFilterRefs`,
//              `writeScopeFilter`).  A reader takes `rowScopeRestrictions` /
//              `readFilterRestrictions` for the read restrictions and
//              `rowScopeWriteGuard` for the write carve-out.  Readers move one
//              backend at a time; each still reading a field is a DEFERRED
//              waiver that expires.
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
const DIRECT = /\b(contextFilters|contextFilterOrigins|contextFilterRefs|writeScopeFilter)\b/;
const INPUTS = /\b(policyRowRules|policyReadLevels|policyWriteLevels|policyDenies|tenancyFloor)\b/;

/** A deferral may not be parked further out than this. */
const MAX_DEFERRAL_DAYS = 180;

type Waiver = { deferred: string; reviewUntil: string };

/** `file` → its waiver for the `composer` rule. */
const WAIVERS: Readonly<Record<string, Waiver>> = {};

/** The waiver count may only fall: a swap deletes its waiver and lowers this. */
const WAIVER_CEILING = 0;

const DIRECT_DEFERRAL: Waiver = {
  deferred: "reads the stored filter fields; moves onto the plan fact in its backend's swap",
  reviewUntil: "2027-01-31",
};

/** `file` → its waiver for the `direct` rule. */
const DIRECT_WAIVERS: Readonly<Record<string, Waiver>> = {
  "src/generator/typescript/emit/mikroorm-filter.ts": DIRECT_DEFERRAL,
  "src/generator/typescript/repository-document-builder.ts": DIRECT_DEFERRAL,
  "src/generator/typescript/repository-find-predicate.ts": DIRECT_DEFERRAL,
  "src/generator/dotnet/cqrs/commands.ts": DIRECT_DEFERRAL,
  "src/generator/dotnet/emit/dapper.ts": DIRECT_DEFERRAL,
  "src/generator/dotnet/emit/efcore.ts": DIRECT_DEFERRAL,
  "src/generator/dotnet/emit/repository.ts": DIRECT_DEFERRAL,
  "src/generator/dotnet/index.ts": DIRECT_DEFERRAL,
  "src/generator/dotnet/query-projection-emit.ts": DIRECT_DEFERRAL,
  "src/generator/java/capability-filter.ts": DIRECT_DEFERRAL,
  "src/generator/java/emit/document-store.ts": DIRECT_DEFERRAL,
  "src/generator/java/emit/query-projection-reads.ts": DIRECT_DEFERRAL,
  "src/generator/java/emit/write-scope.ts": DIRECT_DEFERRAL,
  "src/generator/python/find-predicate.ts": DIRECT_DEFERRAL,
  "src/generator/python/repository-builder.ts": DIRECT_DEFERRAL,
  "src/generator/python/routes-builder.ts": DIRECT_DEFERRAL,
  "src/generator/elixir/vanilla/api-emit.ts": DIRECT_DEFERRAL,
  "src/generator/elixir/vanilla/capability-filter.ts": DIRECT_DEFERRAL,
  "src/generator/elixir/vanilla/context-emit.ts": DIRECT_DEFERRAL,
  "src/generator/elixir/vanilla/document-emit.ts": DIRECT_DEFERRAL,
};

/** The `direct` waiver count may only fall. */
const DIRECT_WAIVER_CEILING = 20;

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
      "render `composeRowScope(rowScope(…))` or `rowScopeRestrictions(…)` (src/ir/plan/row-scope.ts) instead of deriving the read restrictions",
    ).toEqual([]);
  });

  it("direct: no emitter reads the stored filter fields outside a live waiver", () => {
    const offenders = FILES.filter(
      (f) => DIRECT.test(code(f)) && !Object.hasOwn(DIRECT_WAIVERS, f),
    );
    expect(
      offenders,
      "read `rowScopeRestrictions(…)` / `rowScopeWriteGuard(…)` (src/ir/plan/row-scope.ts) instead of `contextFilters` / `writeScopeFilter`",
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

  it("direct waivers ratchet: each names a file that still reads a stored field", () => {
    const stale = Object.keys(DIRECT_WAIVERS).filter(
      (f) => !fs.existsSync(path.join(ROOT, f)) || !DIRECT.test(code(f)),
    );
    expect(stale, "delete the waiver of a file that reads the plan fact now").toEqual([]);
  });

  it("waivers expire and stay under the ceiling", () => {
    const today = new Date();
    const problems = [...Object.entries(WAIVERS), ...Object.entries(DIRECT_WAIVERS)]
      .map(([f, w]) => [f, waiverProblem(w, today)] as const)
      .filter(([, p]) => p !== "")
      .map(([f, p]) => `${f}: ${p}`);
    expect(problems).toEqual([]);
    expect(Object.keys(WAIVERS).length).toBeLessThanOrEqual(WAIVER_CEILING);
    expect(Object.keys(DIRECT_WAIVERS).length).toBeLessThanOrEqual(DIRECT_WAIVER_CEILING);
  });
});
