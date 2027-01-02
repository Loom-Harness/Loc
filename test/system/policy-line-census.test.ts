// A `policy` line on an abstract base holds for every subtype
// (D-INHERITED-CAPABILITIES), so "which gate does this aggregate answer to" has
// one reader, `src/ir/util/policy-lines.ts`: the lines that name the aggregate
// and the lines that name a base above it.
//
// Source census (TypeScript AST): what it guards is which helper a reader
// calls, which no booted tier can observe.

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

const ROOT = join(__dirname, "..", "..");
const FIELDS = new Set(["policyReadGates", "policyWriteGates"]);

/** The files that read the lines as the author wrote them, with the reason. */
const AS_WRITTEN: Record<string, string> = {
  "src/ir/util/policy-lines.ts": "the reader",
  "src/ir/util/merge-contexts.ts": "concatenates the lines of the merged contexts",
  "src/ir/util/bodies.ts": "hands each written gate to the validator rules once",
  "src/conformance/sweep-facts.ts":
    "the sweep works the inherited lines out itself, so that it can contradict the compiler",
  "src/ir/enrich/mask-gates.ts": "asks whether the model writes any line",
  "src/ir/plan/promises.ts": "asks whether the model writes any line",
  "src/ir/plan/served-rows.ts": "a built-in aggregate, which extends nothing",
  "src/ir/plan/channel-plan.ts": "a built-in aggregate, which extends nothing",
  "src/ir/enrich/default-deny-reads.ts": "the built-in aggregates, which extend nothing",
  "src/ir/validate/checks/history-read-checks.ts": "a built-in aggregate, which extends nothing",
  "src/ir/validate/checks/query-checks.ts": "judges each line where it is written",
  "src/ir/validate/checks/orgless-gate-checks.ts": "judges each line where it is written",
  "src/ir/validate/checks/resource-read-gate-checks.ts": "a resource, which extends nothing",
  "src/ir/validate/checks/frozen-target-checks.ts": "judges each line where it is written",
};

function reads(path: string, text: string): string[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    const name = ts.isPropertyAccessExpression(n)
      ? n.name.text
      : ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression)
        ? n.argumentExpression.text
        : ts.isBindingElement(n) && ts.isIdentifier(n.propertyName ?? n.name)
          ? ((n.propertyName ?? n.name) as ts.Identifier).text
          : undefined;
    if (name !== undefined && FIELDS.has(name))
      out.push(`${path}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("policy line census", () => {
  const files = liveSourceFiles(join(ROOT, "src")).filter(
    (f) => !relative(ROOT, f).startsWith("src/ir/lower/"),
  );
  const found = files.flatMap((f) => {
    const path = relative(ROOT, f);
    const text = readFileSync(f, "utf8");
    return [...FIELDS].some((x) => text.includes(x)) ? reads(path, text) : [];
  });
  const reading = new Set(found.map((at) => at.replace(/:\d+$/, "")));

  it("only the listed files read the lines as written", () => {
    expectReach("source files", files.length, 900);
    expect(
      found.filter((at) => !(at.replace(/:\d+$/, "") in AS_WRITTEN)),
      "ask `readGateLine` / `writeGateLine` (src/ir/util/policy-lines.ts): a line on an abstract base holds for every subtype",
    ).toEqual([]);
  });

  it("lists no file that reads none", () => {
    expect(Object.keys(AS_WRITTEN).filter((p) => !reading.has(p))).toEqual([]);
  });

  it("sees each way of reading the field", () => {
    expect(reads("x.ts", "ctx.policyReadGates.find((g) => g.aggregate === a.name);")).toHaveLength(
      1,
    );
    expect(reads("x.ts", 'ctx["policyWriteGates"];')).toHaveLength(1);
    expect(reads("x.ts", "const { policyReadGates: g } = ctx;")).toHaveLength(1);
  });
});
