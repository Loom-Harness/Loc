// Workflow create-declaration well-formedness (workflow-and-applier.md A2-S5f,
// validation rules 21–22).  A workflow may declare several `create` starters,
// one per entry point; these checks keep that set unambiguous so the runtime
// routes a command to exactly one starter and the `params`/`statements` facade
// has a single primary create to project from.
//
// Rules 23–24 (event-triggered overlap / create-vs-on correlation) are deferred
// until event-triggered-create lowering derives `eventRef` and the
// `create(event: E)` binding stops colliding with the `event` keyword.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/index.js";

function src(members: string): string {
  return `
    system S { subdomain M { context C {
      aggregate Order { total: int }
      workflow Fulfillment {
        ${members}
      }
    }}}`;
}

/** Workflow create-declaration diagnostics (by code) from the IR validator. */
async function diagsFor(members: string): Promise<string[]> {
  const { model } = await parseString(src(members), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => (d.code ?? "").includes("create"))
    .map((d) => d.code ?? "");
}

describe("workflow create-declaration well-formedness", () => {
  it("accepts one canonical create plus a named variant (rule 21/22)", async () => {
    const diags = await diagsFor(`
      create(orderId: Order id) { let o = Order.get(orderId) }
      create byImport(orderId: Order id) { let o = Order.get(orderId) }
    `);
    expect(diags).toEqual([]);
  });

  it("rejects two unnamed (canonical) creates (rule 21)", async () => {
    const diags = await diagsFor(`
      create(orderId: Order id) { let o = Order.get(orderId) }
      create(orderId: Order id) { let o = Order.get(orderId) }
    `);
    expect(diags).toContain("loom.canonical-create-duplicate-workflow");
  });

  it("rejects two creates sharing a name (rule 22)", async () => {
    const diags = await diagsFor(`
      create start(orderId: Order id) { let o = Order.get(orderId) }
      create start(orderId: Order id) { let o = Order.get(orderId) }
    `);
    expect(diags).toContain("loom.create-name-conflict-workflow");
  });

  it("accepts a single canonical create (the common case)", async () => {
    const diags = await diagsFor(`create(orderId: Order id) { let o = Order.get(orderId) }`);
    expect(diags).toEqual([]);
  });
});

// An event parameter is a subscription only as the sole parameter of a `by`
// create; every other shape would publish the event as a request body, or
// subscribe to nothing.
describe("event-typed workflow create parameter", () => {
  const codes = async (members: string): Promise<string[]> => {
    const { model } = await parseString(
      `system S { subdomain M { context C {
        aggregate Order { total: int }
        event Placed { order: Order id }
        workflow W { orderId: Order id
          ${members} }
      }}}`,
      { validate: false },
    );
    return validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.code === "loom.workflow-create-event-param")
      .map((d) => d.message);
  };

  it.each([
    ["no `by`", "create(e: Placed) { let o = Order.get(e.order) }"],
    ["a named create", "create start(e: Placed) { let o = Order.get(e.order) }"],
    ["beside another parameter", "create(e: Placed, n: int) { let o = Order.get(e.order) }"],
    ["an optional event", "create(e: Placed?) { let n = 1 }"],
    ["a list of events", "create(es: Placed[]) { let n = 1 }"],
  ])("refuses %s as a forgeable command body", async (_label, members) => {
    const messages = await codes(members);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(".<field>");
    expect(messages[0]).toContain("forge");
  });

  it("refuses `by` beside another parameter, which subscribes to nothing", async () => {
    const messages = await codes(
      "create(e: Placed, n: int) by e.order { let o = Order.get(e.order) }",
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("never runs");
  });

  it("accepts the event-started form, named or not", async () => {
    expect(await codes("create(e: Placed) by e.order { let o = Order.get(e.order) }")).toEqual([]);
    expect(await codes("create start(e: Placed) by e.order { let n = 1 }")).toEqual([]);
  });
});
