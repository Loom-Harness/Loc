// A declaration another context makes under the same name never answers for the
// one a body names: an observer's target, the slot a `long` goes into.  The assertions
// are on the IR and its diagnostics: what differs is which declaration was read.

import { describe, expect, it } from "vitest";
import { withLongWidenings } from "../../src/ir/plan/long-widening.js";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { forEachContextExpr } from "../../src/ir/util/model-exprs.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/index.js";

/** `body` in context `Own`, with `namesake` in a context before and after it. */
const beside = (body: string, namesake: string) => [
  `system S { subdomain D { context Aaa { ${namesake} } context Own { ${body} } } }`,
  `system S { subdomain D { context Own { ${body} } context Zzz { ${namesake} } } }`,
];

const codes = async (source: string, prefix: string) =>
  validateLoomModel(await buildLoomModel(source))
    .filter((d) => d.code?.startsWith(prefix) && d.source?.startsWith("Own"))
    .map((d) => d.code);

describe("a namesake of another context", () => {
  it("does not lend an observer's target its append-only rule", async () => {
    const body = `aggregate Trail { n: int }
      aggregate Use { n: int  observe onUpdate { Trail.create(n: 1) } }`;
    const sealed = "aggregate Trail { n: int  precondition onUpdate, onDelete false }";
    for (const source of beside(body, sealed))
      expect(await codes(source, "loom.observe-body-effect")).toEqual(["loom.observe-body-effect"]);
  });

  it("does not type the slot a `long` goes into", async () => {
    const body = `valueObject Size { bytes: long }
      aggregate Use { n: int  size: Size  operation grow() { size := Size { bytes: n } } }`;
    for (const source of beside(body, "valueObject Size { bytes: string }")) {
      const loom = await buildLoomModel(source);
      const own = withLongWidenings(loom.systems[0]!)
        .subdomains.flatMap((s) => s.contexts)
        .find((c) => c.name === "Own")!;
      const widened: ExprIR[] = [];
      forEachContextExpr(own, ({ expr }) => {
        if (expr.kind === "convert" && expr.target === "long") widened.push(expr);
      });
      expect(widened).toHaveLength(1);
    }
  });
});
