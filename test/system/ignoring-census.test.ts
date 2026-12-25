// `ignoring` census: one answer to "which filters does this clause drop".
//
// A read's `ignoring` clause drops restrictions, and every backend names the
// ones it drops in its own idiom (EF `IgnoreQueryFilters([...])`, MikroORM
// `filters: {…: false}`, Hibernate `disableFilter`, an in-app document filter,
// a SQL predicate left out).  Which ones drop is a decision, not an idiom, so
// it lives once in the plan: `ignoringDrops(capability, ignoring)`,
// `hasIgnoring(ignoring)` and a read scope's `dropped` restrictions
// (`src/ir/plan/row-scope.ts`).  Two rules hold it:
//
//   single  no emitter tests `ignoring` membership itself (a `bypassCaps`
//           lookup, a `bypassAll ||` decision, a local copy of the drop
//           rule).  A reader still deciding is waived with a dated deferral;
//           the waivers ratchet and only fall.
//   split   `ignoring tenantOwned` drops only the floor (row 320): a tenancy
//           restriction whose scope has a reach conjunct (`rowScopeParts`) is
//           never dropped whole.  Node asks the plan for the split form
//           (`split: true`), and every node reader of a scope must.  The frozen
//           backends apply the tenancy term as one filter and drop it whole,
//           so for them the rule is held behind a dated deferral that asserts
//           it still fails.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  composeRowScope,
  principalIdType,
  rowScope,
  rowScopeParts,
  rowScopeRestrictions,
} from "../../src/ir/plan/row-scope.js";
import type { EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { TENANT_OWNED_CAPABILITY } from "../../src/ir/util/tenant-stance.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, REPO_ROOT, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SCANNED = ["src/generator", "src/platform"];

/** A deferral may not be parked further out than this. */
const MAX_DEFERRAL_DAYS = 180;

type Waiver = { deferred: string; reviewUntil: string; blockedBy: string };

/** An emitter deciding `ignoring` membership itself. */
const DECIDES =
  /bypassCaps[^\n;]*\.(includes|has)\(|new Set\([^)\n]*bypassCaps|bypassAll\s*(\|\||&&)|(\|\||&&)\s*!?[\w.?]*bypassAll\b|bypassCaps\??\.length|bypassCaps \?\? \[\]\)\.length|if \(!?[\w.?]*bypassAll\)|\bfunction (bypassDrops|isBypassedBy)\b/;

/** `file` → its deferral for the `single` rule. */
const SINGLE_WAIVERS: Readonly<Record<string, Waiver>> = {};

/** The `single` waiver count may only fall. */
const SINGLE_WAIVER_CEILING = 0;

/** The held `split` rule: a frozen backend's tenancy restriction drops whole. */
const SPLIT_HELD: Waiver | undefined = {
  deferred:
    "every frozen backend applies the tenancy term as one filter, so `ignoring tenantOwned` drops " +
    "the caller's reach with the floor; splitting it is the held half of #6373 (row 320)",
  reviewUntil: "2027-03-31",
  blockedBy: "#6373",
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

/** The file's text with comments blanked, so prose is not code. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(REPO_ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

function waiverProblem(w: Waiver, today: Date): string {
  if (w.deferred.trim() === "") return "a deferral needs a reason";
  if (!/^#\d+$/.test(w.blockedBy)) return `blockedBy "${w.blockedBy}" is not an issue`;
  const due = Date.parse(`${w.reviewUntil}T23:59:59Z`);
  if (Number.isNaN(due)) return `reviewUntil "${w.reviewUntil}" is not a date`;
  if (due < today.getTime()) return `the deferral expired on ${w.reviewUntil}`;
  if ((due - today.getTime()) / 86_400_000 > MAX_DEFERRAL_DAYS) {
    return `reviewUntil ${w.reviewUntil} is past the ${MAX_DEFERRAL_DAYS}-day cap`;
  }
  return "";
}

/** Every policy-shaped tenancy restriction an `ignoring tenantOwned` read
 *  drops whole, over the tracked models. */
async function wholeDrops(split: boolean): Promise<{ violations: string[]; shaped: number }> {
  const violations: string[] = [];
  let shaped = 0;
  for (const ddd of trackedDddFiles()) {
    const source = ddd.startsWith("test/fixtures/corpus/")
      ? fs
          .readFileSync(path.join(REPO_ROOT, ddd), "utf8")
          .replaceAll("__PLATFORM__", platformSource("node"))
      : dddSourceOf(ddd);
    let loom: EnrichedLoomModel;
    try {
      loom = await buildLoomModel(source);
    } catch {
      continue;
    }
    for (const sys of loom.systems) {
      const idType = principalIdType(sys);
      for (const ctx of sys.subdomains.flatMap((s) => s.contexts)) {
        for (const agg of ctx.aggregates) {
          const scope = rowScope(agg, "read", ctx, idType);
          if (composeRowScope(scope) === undefined) continue;
          if (rowScopeParts(scope)?.reach === undefined) continue;
          shaped++;
          const read = rowScopeRestrictions(agg, ctx.aggregates, {
            ignoring: { bypassCaps: [TENANT_OWNED_CAPABILITY] },
            split,
          });
          // Outside tenancy the reach is a restriction of its own.
          const kept = read.restrictions.some(
            (r) => r.kind === "tenancy" || (r.slot !== undefined && r.slot === agg.reachSlot),
          );
          if (!kept) {
            violations.push(`${ddd} → ${ctx.name}.${agg.name}`);
          }
        }
      }
    }
  }
  return { violations, shaped };
}

describe("ignoring census: the plan decides what a clause drops", () => {
  const files = SCANNED.flatMap(sourceFiles);

  it("single: no emitter decides `ignoring` membership outside a live waiver", () => {
    expectReach("emitter source files", files.length, 100);
    const offenders = files.filter(
      (f) => DECIDES.test(code(f)) && !Object.hasOwn(SINGLE_WAIVERS, f),
    );
    expect(
      offenders,
      "ask the plan which restrictions a read's `ignoring` drops: `ignoringDrops`, " +
        "`hasIgnoring`, or the read scope's `dropped` (src/ir/plan/row-scope.ts)",
    ).toEqual([]);
  });

  it("single: waivers are live, match an offender, and only fall", () => {
    const today = new Date();
    const problems = Object.entries(SINGLE_WAIVERS).flatMap(([f, w]) => {
      const p = waiverProblem(w, today);
      if (p) return [`${f}: ${p}`];
      if (!fs.existsSync(path.join(REPO_ROOT, f)) || !DECIDES.test(code(f))) {
        return [`${f}: stale — it no longer decides membership itself; delete its waiver`];
      }
      return [];
    });
    expect(problems, problems.join("\n")).toEqual([]);
    expect(Object.keys(SINGLE_WAIVERS).length).toBeLessThanOrEqual(SINGLE_WAIVER_CEILING);
  });

  it("split: on node, `ignoring tenantOwned` keeps the reach of every aggregate that has one", async () => {
    const { violations, shaped } = await wholeDrops(true);
    expectReach("policy-shaped tenancy restrictions", shaped, 1);
    expect(violations, violations.join("\n")).toEqual([]);
  }, 600_000);

  it("split: every node reader of a scope asks for the split form", () => {
    const READS =
      /\b(rowScopeRestrictions|rowScopeWriteGuard|streamTenancyFor|existsScopePredicates|cachePlanFor)\(((?:[^()]|\([^()]*\))*)\)/g;
    const calls = ["src/generator/typescript", "src/platform/hono"]
      .flatMap(sourceFiles)
      .flatMap((f) => [...code(f).matchAll(READS)].map((m) => ({ f, call: m[0] })));
    expectReach("node readers of a row scope", calls.length, 10);
    const whole = calls.filter((c) => !/split: true/.test(c.call)).map((c) => `${c.f}: ${c.call}`);
    expect(whole, "pass `split: true`: the whole form drops the caller's rules").toEqual([]);
  });

  it("split: a frozen backend still drops a reach-bearing tenancy restriction whole", async () => {
    const { violations, shaped } = await wholeDrops(false);
    expectReach("policy-shaped tenancy restrictions", shaped, 1);
    if (SPLIT_HELD) {
      expect(waiverProblem(SPLIT_HELD, new Date())).toBe("");
      expect(
        violations.length,
        "the split has landed: delete SPLIT_HELD and keep the rule binding",
      ).toBeGreaterThan(0);
      return;
    }
    expect(violations, violations.join("\n")).toEqual([]);
  }, 600_000);
});
