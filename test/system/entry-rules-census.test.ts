// The entry-rules plan (`src/ir/plan/entry-rules.ts`, `version-rung.ts`) is
// the one statement of the model's rules per entry and of the concurrency
// convention.  Two ways a reader drifts from it:
//
//   - re-spelling the `If-Match` grammar, or re-deciding which by-id read sends
//     an `ETag`, in an emitter instead of reading `IF_MATCH_PATTERN` /
//     `getByIdSendsETag` — the reference backend and the contract would then
//     disagree the day one of them changes;
//   - a describing reader (the reference OpenAPI document's rules, the
//     briefs) reading the rule facts underneath the plan — invariants, the
//     reference scopes, merge-patch, the version check, the tenancy floor —
//     itself, and choosing its own subset.  A reader imports the rules and the
//     entries, nothing else from the compiler.
//
// String census over source (what it guards is an import and spelling
// discipline no booted tier can observe).  The waivers are frozen backends
// that spell the grammar in their own language; they ratchet: a stale one
// fails.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { IF_MATCH_PATTERN } from "../../src/ir/plan/version-rung.js";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = join(__dirname, "..", "..");

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

const rel = (p: string) => relative(ROOT, p).replaceAll("\\", "/");

/** The grammar's distinctive core, as any of the languages spells it. */
const GRAMMAR = /\(\?:"\(\\{1,2}d\+\)"\|\(\\{1,2}d\+\)\)/;

/** Frozen backends that spell the grammar in their own regex dialect. */
const GRAMMAR_WAIVERS: Record<string, string> = {
  "src/generator/elixir/vanilla/version-check-ex.ts": "frozen: an Elixir ~r sigil",
  "src/generator/python/index.ts": "frozen: a Python raw-string regex",
};

/** The readers that describe an entry's rules to an implementer. */
const RULE_READERS = ["src/system/openapi-rules.ts", "src/system/briefs.ts"];

/** What a rule reader may import from the IR: the rules, the entries they are
 *  about, the view of the system they are read in, and the IR's types.  Any other IR import is a fact read underneath
 *  the plan. */
const READER_IMPORTS = new Set([
  "../ir/plan/entry-rules.js",
  "../ir/plan/entry-surface.js",
  "../ir/types/loom-ir.js",
  "../ir/util/tenancy-view.js",
]);

describe("entry-rules census", () => {
  it("states the If-Match grammar once, in the plan", () => {
    expect(GRAMMAR.test(IF_MATCH_PATTERN)).toBe(true);
    const scanned = ["src/generator", "src/platform", "src/system"].flatMap((d) =>
      tsFiles(join(ROOT, d)),
    );
    expectReach("emitter source files", scanned.length, 500);
    const spelled = scanned
      .filter((f) => GRAMMAR.test(readFileSync(f, "utf8")))
      .map(rel)
      .sort();
    expect(spelled).toEqual(Object.keys(GRAMMAR_WAIVERS).sort());
  });

  it("decides the by-id ETag in the plan: a handler's read asks getByIdSendsETag", () => {
    const routes = readFileSync(join(ROOT, "src/ir/plan/route-concurrency.ts"), "utf8");
    expect(routes).toContain("getByIdSendsETag(aggregate)");
    expect(routes).not.toMatch(/sendsETag\s*=\s*readsIfMatch/);
  });

  it("a rule reader reads the rules through entryRules only", () => {
    const offenders: string[] = [];
    for (const f of RULE_READERS) {
      const p = join(ROOT, f);
      if (!existsSync(p)) continue;
      const text = readFileSync(p, "utf8");
      for (const m of text.matchAll(/from\s+"([^"]+)"/g)) {
        const spec = m[1]!;
        if (spec.startsWith("../ir/") && !READER_IMPORTS.has(spec)) offenders.push(`${f}: ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
