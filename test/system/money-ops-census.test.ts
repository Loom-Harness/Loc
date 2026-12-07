// Gate for D-MONEY-V2 (docs/decisions).
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

// ---------------------------------------------------------------------------
// Money-operator census: whether an expression is a Money operator, what it
// computes and whether it checks the currency is decided once — the algebra
// (`src/util/money-algebra.ts`), read by the typing pass and the IR plan
// (`moneyOpPlan`, `src/ir/plan/money-ops.ts`).  A target asks the plan; it
// never tests a type's name against `Money` itself, because a second copy of
// the classification is where one backend learns a rule (the ratio checks the
// currency) and the next does not.
//
// THE DETECTOR: outside the owners below, a source line that compares against
// the Money name — `isMoneyName(` or `=== MONEY` / `== "Money"` /
// `=== "Money"`.  Comment lines never count.
// ---------------------------------------------------------------------------

const ROOT = path.resolve(import.meta.dirname, "../..");

/** The files that own the classification. */
const OWNERS: ReadonlySet<string> = new Set([
  "src/util/money-algebra.ts",
  "src/ir/plan/money-ops.ts",
  "src/language/typing/elaborate.ts",
]);

/** Files whose `Money` comparison is not the value object's type: each with
 *  the reason. */
const NOT_THE_TYPE: Readonly<Record<string, string>> = {
  "src/ir/util/money-locale-format.ts": "the `Money(…)` page display primitive, a call by name",
};

const DETECTOR = /isMoneyName\(|[!=]==?\s*(MONEY\b|"Money")|(MONEY\b|"Money")\s*[!=]==?/;

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "generated") continue;
      sources(p, out);
    } else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** Each `file:line` outside the owners that re-derives the classification. */
export function moneyCensusHits(files: readonly string[]): string[] {
  const hits: string[] = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join("/");
    if (OWNERS.has(rel) || rel in NOT_THE_TYPE) continue;
    fs.readFileSync(f, "utf8")
      .split("\n")
      .forEach((line, i) => {
        const t = line.trim();
        if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
        if (DETECTOR.test(line)) hits.push(`${rel}:${i + 1}: ${t}`);
      });
  }
  return hits;
}

describe("money-ops census", () => {
  it("no target re-derives whether an expression is a Money operator", () => {
    const files = sources(path.join(ROOT, "src"));
    expectReach("src files", files.length, 1500);
    expect(moneyCensusHits(files)).toEqual([]);
  });

  it("the detector sees a re-derivation", () => {
    const probe = path.join(ROOT, "test/system/.money-census-probe.ts");
    fs.writeFileSync(probe, 'if (t.name === "Money") return true;\n');
    try {
      expect(moneyCensusHits([probe])).toHaveLength(1);
    } finally {
      fs.rmSync(probe);
    }
  });

  it("every owner and waiver exists, and each waiver still compares the name", () => {
    for (const f of OWNERS) expect(fs.existsSync(path.join(ROOT, f)), f).toBe(true);
    for (const f of Object.keys(NOT_THE_TYPE)) {
      const text = fs.readFileSync(path.join(ROOT, f), "utf8");
      expect(DETECTOR.test(text), `stale waiver: ${f}`).toBe(true);
    }
  });
});
