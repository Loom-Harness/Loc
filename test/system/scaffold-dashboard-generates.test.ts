// `dashboard` must survive its own aggregation gate.
//
// Regression for a MAIN-BREAKING defect: `loom.projection-aggregate-arg-not-
// columnar` (added with the grouped read model, M-T4.2) required an
// aggregation argument to be a member access rooted at `this`.  A PARSED
// `sum(o.total)` lowers to exactly that — but a MACRO-BUILT one does not, so
// the gate rejected `dashboard`'s own emitted projection and EVERY
// `has dashboard` context stopped generating (`ddd generate system`
// exited non-zero).  The macro's output was fine all along; the emitters
// render it correctly — verified against the pre-gate commit, which emitted
// `sum(schema.orders.total)`.
//
// The gate now tests `member`, matching what every backend's `aggregateColumn`
// can actually emit (it reads `.member` alone).
//
// This asserts on the IR VALIDATOR rather than on generated files: the
// emitters were never the problem, and a generate-only check passes even with
// the bug (the toolkit helper does not run phase ⑦).  The macro's AST-level
// tests stayed green throughout too — which is exactly why this defect reached
// `main`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const SRC = `system Shop {
  subdomain Sales {
    context Orders has handlers, dashboard {
      aggregate Order is optimisticallyConcurrent { code: string  total: money  lineCount: int }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource oState { for: Orders, kind: state, use: pg }
  deployable api { platform: node contexts: [Orders] resources: [oState] serves: SalesApi port: 8080 }
}`;

async function analyse(src = SRC) {
  const { model } = await parseString(src, { validate: false });
  const loom = enrichLoomModel(lowerModel(model));
  return { loom, diags: validateLoomModel(loom) };
}

describe("dashboard survives the aggregation gate", () => {
  it("actually expands — the macro emitted its totals projection", async () => {
    // Guards the test itself: if the macro stopped expanding in this harness
    // the diagnostic assertion below would pass vacuously.
    const { loom } = await analyse();
    const ctx = allContexts(loom).find((c) => c.name === "Orders");
    expect(ctx?.projections.map((p) => p.name)).toContain("OrderTotals");
  });

  it("raises no aggregate-arg diagnostic on its own emitted sums", async () => {
    const { diags } = await analyse();
    const offenders = diags.filter((d) => d.code === "loom.projection-aggregate-arg-not-columnar");
    expect(offenders.map((d) => d.message)).toEqual([]);
  });
});

// A projection row is served unredacted, so the macro may not aggregate a
// `mask unless` field: its own output would be refused.
describe("dashboard over an aggregate with a masked field", () => {
  const masked = (members: string) =>
    SRC.replace(
      "system Shop {",
      "system Shop {\n  roles { manager }\n  user { id: string  role: string }",
    )
      .replace(
        "aggregate Order is optimisticallyConcurrent { code: string  total: money  lineCount: int }",
        members,
      )
      .replace("port: 8080 }", "port: 8080 auth: required }");
  const MASK = 'mask unless currentUser.role == "manager"';
  const projections = (loom: Awaited<ReturnType<typeof analyse>>["loom"]) =>
    allContexts(loom)
      .find((c) => c.name === "Orders")!
      .projections.map((p) => ({
        name: p.name,
        fields: (p.query?.selects ?? []).map((s) => s.field),
      }));

  it("skips the masked columns and keeps the other tiles", async () => {
    const { loom, diags } = await analyse(
      masked(`aggregate Order {
        code: string
        total: money ${MASK}
        lineCount: int
        createdAt: datetime ${MASK}
        placedAt: datetime
      }`),
    );
    expect(projections(loom)).toEqual([
      { name: "OrderTotals", fields: ["rowCount", "lineCountSum"] },
      { name: "OrderPerDay", fields: ["day", "rowCount"] },
    ]);
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("emits nothing when a contained part has a masked field", async () => {
    const { loom, diags } = await analyse(
      masked(`aggregate Order {
        code: string
        contains lines: Line[]
        entity Line { cost: money ${MASK} }
      }`),
    );
    expect(projections(loom)).toEqual([]);
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});
