// Gathered-read census: no reader decides where another context's rows live,
// or what a read of them must apply.
//
// Both are plan facts in `src/ir/plan/gathered-read.ts`: `sameStorage` (which
// hosted contexts share a storage) and `gatheredRead` (each source and join of
// a projection, with its declaring context and the producer's gate, scope and
// masks).  Three rules:
//
//   colocation — a comparison of two `storageName`s, over `src/`: deciding
//                whether two contexts share a storage outside `sameStorage`.
//   home       — a "which context declares aggregate X" lookup
//                (`c.aggregates.some((a) => a.name === …)`) in `src/ir/plan/`
//                or a projection reader: the declaring context is
//                `declaringContext` / `gatheredRead`.
//   policy     — a projection reader computing a read gate, row scope or mask
//                itself (`byIdRouteFind`, `listReadGate`, `rowScope…`,
//                `readFilterRestrictions`, `responseMaskedFields`,
//                `aggregateWireMasked`): it takes them off `gatheredRead`.
//                Readers still on their own lookup are DEFERRED waivers that
//                expire.
//
// Waivers ratchet: a waived file that no longer matches fails until its waiver
// is deleted, and a deferral fails once its `reviewUntil` passes or is parked
// more than MAX_DEFERRAL_DAYS out.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");
const FACT = "src/ir/plan/gathered-read.ts";

const COLOCATION = /\.storageName\s*[!=]==\s*[\w?.!()[\]]+\.storageName\b/;
const HOME = /\.aggregates\.some\(\s*\(?(\w+)(?::[^)]*)?\)?\s*=>\s*\1\.name\s*===/;
const POLICY =
  /\b(byIdRouteFind|listReadGate|rowScope|rowScopeRestrictions|composeRowScope|readFilterRestrictions|responseMaskedFields|aggregateWireMasked)\s*\(/;

/** The projection readers: every file that renders a projection's
 *  `from` / `join` read. */
const PROJECTION_READERS = [
  "src/platform/hono/shared/projection-query-routes-builder.ts",
  "src/generator/dotnet/query-projection-emit.ts",
  "src/generator/python/query-projections-builder.ts",
  "src/generator/java/emit/query-projection-reads.ts",
  "src/generator/elixir/vanilla/query-projections-emit.ts",
  "src/generator/_projection/join-read.ts",
];

const MAX_DEFERRAL_DAYS = 180;

type Waiver = { deferred: string; reviewUntil: string };

/** `file` → its waiver for the `policy` rule. */
const POLICY_WAIVERS: Readonly<Record<string, Waiver>> = {
  "src/generator/dotnet/query-projection-emit.ts": {
    deferred:
      "the aggregation's source scope, with its `ignoring`; moves onto gatheredRead when the producer policy lands on the merge",
    reviewUntil: "2027-04-30",
  },
  "src/generator/java/emit/query-projection-reads.ts": {
    deferred:
      "the native query's source scope, with its `ignoring`; moves onto gatheredRead when the producer policy lands on the merge",
    reviewUntil: "2027-04-30",
  },
};

/** The `policy` waiver count may only fall. */
const POLICY_WAIVER_CEILING = 2;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "generated") out.push(...sourceFiles(rel));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

/** The file's text with line and block comments blanked. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const ALL = sourceFiles("src").filter((f) => f !== FACT);
const PLAN = ALL.filter((f) => f.startsWith("src/ir/plan/"));

describe("gathered-read census", () => {
  it("reaches the source tree and every projection reader", () => {
    expectReach("source files", ALL.length, 1500);
    expectReach("plan modules", PLAN.length, 50);
    for (const f of PROJECTION_READERS) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
    expect(fs.readFileSync(path.join(ROOT, FACT), "utf8")).toMatch(HOME);
  });

  it("colocation: no file compares two contexts' storages", () => {
    expect(ALL.filter((f) => COLOCATION.test(code(f)))).toEqual([]);
  });

  it("home: no plan module or projection reader looks up an aggregate's declaring context", () => {
    expect([...PLAN, ...PROJECTION_READERS].filter((f) => HOME.test(code(f)))).toEqual([]);
  });

  it("policy: no projection reader computes a read gate, row scope or mask itself", () => {
    const hits = PROJECTION_READERS.filter((f) => POLICY.test(code(f)));
    expect(hits.filter((f) => !POLICY_WAIVERS[f])).toEqual([]);
    expect(
      Object.keys(POLICY_WAIVERS).filter((f) => !hits.includes(f)),
      "stale waiver",
    ).toEqual([]);
    expect(Object.keys(POLICY_WAIVERS).length).toBeLessThanOrEqual(POLICY_WAIVER_CEILING);
  });

  it("deferrals expire", () => {
    const today = new Date();
    for (const [f, w] of Object.entries(POLICY_WAIVERS)) {
      const until = new Date(w.reviewUntil);
      expect(until.getTime(), `${f}: deferral expired`).toBeGreaterThanOrEqual(today.getTime());
      expect(
        (until.getTime() - today.getTime()) / 86_400_000,
        `${f}: parked too far out`,
      ).toBeLessThanOrEqual(MAX_DEFERRAL_DAYS);
    }
  });
});
