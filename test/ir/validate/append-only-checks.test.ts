// `loom.append-only-write`: a Loom-authored write path that reaches an
// aggregate whose save precondition on that write is the constant `false`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";

const model = (
  opts: { header?: string; members?: string; context?: string; deployable?: boolean } = {},
) => `
system Shop {
  subdomain Sales {
    context Orders {
      aggregate Order ${opts.header ?? "with appendOnly"} {
        name: string
        qty: int
        create(name: string, qty: int) { }
        ${opts.members ?? ""}
      }
      repository Orders for Order
      ${opts.context ?? ""}
    }
  }
  storage pg { type: postgres }
  resource sr { for: Orders, kind: state, use: pg }
  deployable api { platform: node, contexts: [Orders], dataSources: [sr], port: 3000  serves: none }
}`;

async function appendOnlyDiags(opts: Parameters<typeof model>[0] = {}): Promise<string[]> {
  const parsed = await parseString(model(opts));
  expect(parsed.doc.parseResult.parserErrors.map((e) => e.message)).toEqual([]);
  const loom = enrichLoomModel(lowerModel(parsed.model));
  return validateLoomModel(loom)
    .filter((d) => d.code === "loom.append-only-write")
    .map((d) => d.message);
}

describe("append-only write checks", () => {
  it("accepts a create-only aggregate and an extern operation", async () => {
    expect(await appendOnlyDiags()).toEqual([]);
    expect(await appendOnlyDiags({ members: "operation bump() extern { }" })).toEqual([]);
  });

  it("refuses an operation that changes the aggregate", async () => {
    const msgs = await appendOnlyDiags({ members: "operation bump() { qty := qty + 1 }" });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("Order: operation 'bump'");
  });

  it("accepts an operation that changes nothing", async () => {
    expect(await appendOnlyDiags({ members: "operation peek(): int { return qty }" })).toEqual([]);
  });

  it("refuses crudish, which synthesises an update and a destroy", async () => {
    const msgs = await appendOnlyDiags({ header: "with appendOnly, crudish" });
    expect(msgs.some((m) => m.includes("operation '"))).toBe(true);
    expect(msgs.some((m) => m.includes("destroy '"))).toBe(true);
  });

  it("refuses a destroy", async () => {
    const msgs = await appendOnlyDiags({ members: "destroy remove() { }" });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("destroy 'remove'");
  });

  it("refuses a handler that removes the row", async () => {
    const msgs = await appendOnlyDiags({
      context: `commandHandler Purge(orderId: Order id) {
        let o = Orders.get(orderId)
        Orders.remove(o)
      }`,
    });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("Purge: removes a 'Order' row");
  });

  it("refuses a workflow that removes the row", async () => {
    const msgs = await appendOnlyDiags({
      context: `workflow Sweep {
        create(orderId: Order id) {
          let o = Orders.get(orderId)
          Orders.remove(o)
        }
      }`,
    });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("Sweep: removes");
  });

  it("reads the constant false, not the capability name", async () => {
    const msgs = await appendOnlyDiags({
      header: "",
      members: `precondition onUpdate (false) else Immutable
        operation bump() { qty := qty + 1 }`,
    });
    expect(msgs).toHaveLength(1);
  });

  it("does not refuse a guarded aggregate whose predicate is not the constant false", async () => {
    expect(
      await appendOnlyDiags({
        header: "",
        members: `precondition onUpdate persisted.qty == 1 else Immutable
        operation bump() { qty := qty + 1 }`,
      }),
    ).toEqual([]);
  });
});
