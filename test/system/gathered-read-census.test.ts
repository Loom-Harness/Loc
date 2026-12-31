// Gathered-read census: no reader decides where another context's rows live,
// or what a read of them must apply.
//
// Both are plan facts in `src/ir/plan/gathered-read.ts`: `sameStorage` (which
// hosted contexts share a storage) and `gatheredRead` (each source and join of
// a projection, with its declaring context and the producer's gate, scope and
// masks).  Four rules:
//
//   colocation — a comparison of two `storageName`s, over `src/`: deciding
//                whether two contexts share a storage outside `sameStorage`.
//   home       — a "which context declares aggregate X" lookup
//                (`c.aggregates.some((a) => a.name === …)`) in `src/ir/plan/`
//                or a projection reader: the declaring context is
//                `aggregateAt` (`src/ir/plan/declaration-home.ts`) /
//                `gatheredRead`.
//   policy     — a projection reader computing a read gate, row scope or mask
//                itself (`byIdRouteFind`, `listReadGate`, `rowScope…`,
//                `readFilterRestrictions`, `responseMaskedFields`,
//                `aggregateWireMasked`): it takes them off `gatheredRead`.
//   row        — an alias looked up by an expression's name: which row, and which
//                member of it, an expression reads is `rowReads` / `joinedRow`
//                (`src/ir/util/join-read.ts`), which tells a lambda's parameter
//                from the joined row it is named like.
//
// Waivers ratchet: a waived file that no longer matches fails until its waiver
// is deleted, and a deferral fails once its `reviewUntil` passes or is parked
// more than MAX_DEFERRAL_DAYS out.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

const ROOT = path.resolve(__dirname, "../..");
const FACT = "src/ir/plan/gathered-read.ts";
const HOME_FACT = "src/ir/plan/declaration-home.ts";

const COLOCATION = /\.storageName\s*[!=]==\s*[\w?.!()[\]]+\.storageName\b/;
const HOME = /\.aggregates\.some\(\s*\(?(\w+)(?::[^)]*)?\)?\s*=>\s*\1\.name\s*===/;
const POLICY =
  /\b(byIdRouteFind|listReadGate|rowScope|rowScopeRestrictions|composeRowScope|readFilterRestrictions|responseMaskedFields|aggregateWireMasked)\s*\(/;

const ROW =
  /\balias(es|Map)?\.(has|get)\((\w+\.)*name\)|\.name\s*===\s*(\w+\.)?(alias|sourceAlias)\b/;
const ROW_FACT = "src/ir/util/join-read.ts";

/** The projection readers: every file that renders a projection's
 *  `from` / `join` read. */
const PROJECTION_READERS = [
  "src/platform/hono/shared/projection-query-routes-builder.ts",
  "src/ir/util/join-read.ts",
];

/** The file's text with line and block comments blanked. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const ALL = liveSourceFiles("src").filter((f) => f !== FACT);
const PLAN = ALL.filter((f) => f.startsWith("src/ir/plan/"));

describe("gathered-read census", () => {
  it("reaches the source tree and every projection reader", () => {
    expectReach("source files", ALL.length, 1360);
    expectReach("plan modules", PLAN.length, 50);
    for (const f of PROJECTION_READERS) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
    expect(fs.readFileSync(path.join(ROOT, HOME_FACT), "utf8")).toMatch(
      /export function aggregateAt\b/,
    );
  });

  it("colocation: no file compares two contexts' storages", () => {
    expect(ALL.filter((f) => COLOCATION.test(code(f)))).toEqual([]);
  });

  it("home: no plan module or projection reader looks up an aggregate's declaring context", () => {
    expect([...PLAN, ...PROJECTION_READERS].filter((f) => HOME.test(code(f)))).toEqual([]);
  });

  it("policy: no projection reader computes a read gate, row scope or mask itself", () => {
    expect(PROJECTION_READERS.filter((f) => POLICY.test(code(f)))).toEqual([]);
  });

  it("row: only one module looks up a joined row by the name an expression reads it by", () => {
    const readers = ALL.filter((f) => /^src\/(ir|platform|generator)\//.test(f));
    expect(readers.filter((f) => ROW.test(code(f)))).toEqual([ROW_FACT]);
  });
});
