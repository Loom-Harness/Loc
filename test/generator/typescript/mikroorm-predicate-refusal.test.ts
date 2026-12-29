// A MikroORM repository method whose predicate the FilterQuery subset cannot
// spell fails generation as `loom.query-emission-invalid` (mode
// `mikroorm-filter`), the way Dapper's `whereToSql` does.  It used to catch the
// lowering's throw and emit a method that compiles and throws
// `"mikroorm v1: this retrieval's predicate is not yet supported"` on its
// first call — a validated model answering a 500.  Every predicate the IR
// validator admits renders (test/system/predicate-position-census.test.ts
// measures that); this pins what happens when one does not.

import { beforeAll, describe, expect, it } from "vitest";
import { QueryEmissionRefusal } from "../../../src/generator/_expr/target.js";
import { mikroFilterOrRefuse } from "../../../src/generator/typescript/emit/mikroorm-filter.js";
import { mikroRetrievalMethod } from "../../../src/generator/typescript/emit/mikroorm-relational.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  RetrievalIR,
} from "../../../src/ir/types/loom-ir.js";
import { withColumnNaming } from "../../../src/ir/util/column-name.js";
import { BOOL_T, INT_T, paramRef, thisPropRef } from "../../_helpers/ir-builders.js";
import { parseString } from "../../_helpers/parse.js";

/** `this.qty > <right>`. */
const gt = (right: ExprIR): ExprIR => ({
  kind: "binary",
  op: ">",
  left: thisPropRef("qty", INT_T),
  right,
  resultType: BOOL_T,
});
/** `this.qty > n` — inside the subset. */
const inSubset = gt(paramRef("n", INT_T));
/** `this.qty > [n]` — a list value has no FilterQuery spelling. */
const outOfSubset = gt({ kind: "list", elements: [paramRef("n", INT_T)] });

const retrieval = (where: ExprIR): RetrievalIR => ({
  name: "findAllByBig",
  params: [{ name: "n", type: INT_T }],
  targetType: { kind: "entity", name: "Item", declKind: "part" },
  where,
  sort: [],
  loadPlan: { kind: "whole" },
});
const shopWith = (r: RetrievalIR): EnrichedBoundedContextIR => ({ ...shop, retrievals: [r] });
/** The body as the emitter of a node deployable writes it. */
const method = (r: RetrievalIR): string =>
  withColumnNaming("reference-id", () =>
    mikroRetrievalMethod(agg, shopWith(r), r, "ItemRow", tail),
  );
const tail = () => ["    return [];"];

let agg: EnrichedAggregateIR;
let shop: EnrichedBoundedContextIR;
beforeAll(async () => {
  const { model, errors } = await parseString(`
    context Shop {
      aggregate Item has crud { sku: string  qty: int }
    }
  `);
  expect(errors).toEqual([]);
  const context = enrichLoomModel(lowerModel(model)).contexts[0];
  const item = context?.aggregates.find((a) => a.name === "Item");
  if (!context || !item) throw new Error("no Item aggregate");
  shop = context;
  agg = item;
});

describe("mikroorm: an out-of-subset predicate is refused, never stubbed", () => {
  it("renders an in-subset retrieval as a real query", () => {
    const m = method(retrieval(inSubset));
    expect(m).toContain("{ qty: { $gt: n } }");
    expect(m).not.toContain("not yet supported");
  });

  it("refuses an out-of-subset retrieval as loom.query-emission-invalid", () => {
    let thrown: unknown;
    try {
      method(retrieval(outOfSubset));
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(QueryEmissionRefusal);
    expect((thrown as QueryEmissionRefusal).code).toBe("loom.query-emission-invalid");
    expect((thrown as QueryEmissionRefusal).mode).toBe("mikroorm-filter");
  });

  it("names the lowering's reason in the refusal", () => {
    expect(() =>
      withColumnNaming("reference-id", () =>
        mikroFilterOrRefuse(outOfSubset, "currentUser", undefined),
      ),
    ).toThrow(/mikroorm-filter: predicate \(mikroorm: unsupported value 'list' in find\)/);
  });
});
