// Ruling 783 — an api-call step's effect key, the header that carries it and
// the callee's key store are decided once, in `src/ir/plan/effect-key.ts`.  A
// backend that read the header or the store's table straight from the shared
// spellings (`RUNTIME_HEADERS.idempotencyKey`, `RUNTIME_TABLES.idempotencyKey`)
// would be deciding where the key goes or which deployable keeps the store on
// its own; it reads the plan's `EFFECT_KEY_HEADER` and the store's answer
// instead.  This scans `src/` for a direct read outside the plan, the
// migration builder (which renders the store's DDL from the plan's columns)
// and the store's node renderer.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";

const DIRECT = /\bRUNTIME_(?:HEADERS|TABLES)\.idempotencyKey\b/;

/** The files that may read the shared spellings directly.  The attack sweep is a
 *  client of the app it judges and may not reach the plan (`sweep.test.ts`): it
 *  names its own requests, and decides nothing for a backend. */
const ALLOWED: ReadonlySet<string> = new Set([
  "src/ir/plan/effect-key.ts",
  "src/ir/plan/system-tables.ts",
  "src/conformance/sweep.ts",
]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "generated") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("the effect key and the key store are decided in the plan", () => {
  const files = sourceFiles(join(REPO_ROOT, "src"));

  it("no file outside the plan reads the header or the store's table directly", () => {
    const hits = files.flatMap((abs) => {
      const file = relative(REPO_ROOT, abs).replaceAll("\\", "/");
      if (ALLOWED.has(file)) return [];
      return readFileSync(abs, "utf8")
        .split("\n")
        .flatMap((line, i) => (DIRECT.test(line) ? [`${file}:${i + 1}  ${line.trim()}`] : []));
    });
    expect(
      hits,
      "read EFFECT_KEY_HEADER / keepsIdempotencyStore from src/ir/plan/effect-key.ts",
    ).toEqual([]);
  });

  it("each allowed file still reads it (a stale row fails)", () => {
    for (const file of ALLOWED)
      expect(DIRECT.test(readFileSync(join(REPO_ROOT, file), "utf8")), file).toBe(true);
  });

  it("the scan reaches src/ (denominator)", () => {
    expectReach("src/ TypeScript files scanned", files.length, 700);
  });
});
