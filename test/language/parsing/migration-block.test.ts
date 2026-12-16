// Parsing coverage for the `migration { rename ... }` block (M-T2.1).
// The block is a top-level ModelMember, isolated from the domain model; its
// `rename Agg.old -> new` steps reference a real aggregate (cross-reference).

import { describe, expect, it } from "vitest";
import { isMigration } from "../../../src/language/generated/ast.js";
import { parseString } from "../../_helpers/parse.js";

const MODEL = (migration: string) => `
system Shop {
  subdomain Sales {
    context Orders {
      aggregate Order {
        quantity: int
        fulfilledAt: datetime
      }
      repository Orders for Order { }
    }
  }
  deployable api { platform: node, contexts: [Orders], port: 3000, serves: none }
}
${migration}
`;

describe("migration block — parsing", () => {
  it("parses a `migration` block with multiple rename steps", async () => {
    const { model, errors } = await parseString(
      MODEL(`
migration "rename-order-fields" {
  Order.qty -> quantity
  Order.shippedAt -> fulfilledAt
}
`),
    );
    expect(errors).toEqual([]);
    const block = model.members.find(isMigration);
    expect(block?.name).toBe("rename-order-fields");
    expect(
      block?.steps.map((r) =>
        r.$type === "ColumnStep" ? `${r.owner.$refText}.${r.field}->${r.renamedTo}` : "TABLE",
      ),
    ).toEqual(["Order.qty->quantity", "Order.shippedAt->fulfilledAt"]);
  });

  it("keeps `migration` usable as an ordinary field / operation name (soft keyword; step is keyword-free)", async () => {
    const { errors } = await parseString(`
context C {
  aggregate A {
    migration: string
    operation rename(v: string) { migration := v }
  }
  repository As for A { }
}
`);
    expect(errors).toEqual([]);
  });

  it("an empty migration block parses", async () => {
    const { errors } = await parseString(MODEL(`migration "noop" { }`));
    expect(errors).toEqual([]);
  });

  it("parses a table/aggregate rename step (`OldName -> NewAggregate`)", async () => {
    const { model, errors } = await parseString(
      MODEL(`migration "rename-order" { Legacy -> Order }`),
    );
    expect(errors).toEqual([]);
    const block = model.members.find(isMigration);
    const step = block?.steps[0];
    expect(step?.$type).toBe("TableRename");
    // Both sides are bare names: the target is resolved on the merged IR.
    expect(step && "fromTable" in step ? step.fromTable : undefined).toBe("Legacy");
    expect(step && "fromTable" in step ? step.to : undefined).toBe("Order");
    expect(step && "fromTable" in step ? step.fromContext : "?").toBeUndefined();
  });

  it("parses a qualified table move (`A.Name -> B.Name`), not a column rename", async () => {
    const { model, errors } = await parseString(
      MODEL(`migration "move-order" {
  Legacy.Order -> Orders.Order
  Order.qty -> quantity
}`),
    );
    expect(errors).toEqual([]);
    const block = model.members.find(isMigration);
    expect(block?.steps.map((r) => r.$type)).toEqual(["TableRename", "ColumnStep"]);
    const move = block?.steps[0];
    expect(
      move?.$type === "TableRename"
        ? `${move.fromContext}.${move.fromTable} -> ${move.toContext}.${move.to}`
        : undefined,
    ).toBe("Legacy.Order -> Orders.Order");
  });

  it("takes a soft-keyword name as either qualifier of a qualified move (`api.Orders -> page.Orders`)", async () => {
    // A deployable is commonly named `api`, a soft keyword; the qualified
    // move names it in either position.
    const { model, errors } = await parseString(
      MODEL(`migration "move-host" {
  api.Orders -> page.Orders
  page.Orders -> api.Orders
}`),
    );
    expect(errors).toEqual([]);
    const block = model.members.find(isMigration);
    expect(
      block?.steps.map((m) =>
        m.$type === "TableRename"
          ? `${m.fromContext}.${m.fromTable} -> ${m.toContext}.${m.to}`
          : m.$type,
      ),
    ).toEqual(["api.Orders -> page.Orders", "page.Orders -> api.Orders"]);
  });

  it("mixes column and table rename steps in one block", async () => {
    const { model, errors } = await parseString(
      MODEL(`migration "evolve" {
  Legacy -> Order
  Order.qty -> quantity
}`),
    );
    expect(errors).toEqual([]);
    const block = model.members.find(isMigration);
    expect(block?.steps.map((r) => r.$type)).toEqual(["TableRename", "ColumnStep"]);
  });
});
