// Gate for D-COMMAND-BUS (docs/decisions).
// On node a record's sender imports its `dispatch<Record>` from the context's
// dispatch module: every record the plan dispatches (`busEntries`) has one,
// routed or not, and there is no second way to it.  A record nothing catches is
// refused in the model wherever a `send` of it can stand, and a dispatch
// function that is not there fails the generated project's `tsc` at its sender.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";

const SOURCE = `system Shop {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        carrier: string = ""
        operation consign(c: string) { carrier := c }
      }
      command ShipOrder { id: Order id  carrier: string }
      commandHandler ShipOrderHandler(cmd: ShipOrder) {
        let o = Order.get(cmd.id)
        o.consign(cmd.carrier)
      }
      command Unrouted { id: Order id }
      commandHandler UnroutedHandler(cmd: Unrouted) {
        let o = Order.get(cmd.id)
        o.consign("x")
      }
      query GetOrderCarrier { id: Order id  prefix: string }
      queryHandler GetOrderCarrierHandler(q: GetOrderCarrier): string {
        let o = Order.get(q.id)
        return q.prefix + o.carrier
      }
    }
  }
  api SalesApi has routes(of: Sales) {
    route POST "/orders/{id}/dispatch" send Ordering.ShipOrder
    route GET "/orders/{id}/carrier" send Ordering.GetOrderCarrier
  }
  storage pg { type: postgres }
  resource st { for: Ordering, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Ordering]
    resources: [st]
    serves: SalesApi
    port: 4000
  }
}`;

async function file(re: RegExp): Promise<string> {
  const files = await generateSystemFiles(SOURCE);
  const hit = [...files.entries()].find(([p]) => re.test(p));
  expect(hit, `no file matching ${re}`).toBeDefined();
  return hit![1];
}

describe("node command bus", () => {
  it("dispatches a record no route sends", async () => {
    const dispatch = await file(/\/ordering\/dispatch\.ts$/);
    expect(dispatch).toMatch(/^export async function dispatchUnrouted\(/m);
    expect(dispatch).toContain("export type Unrouted = { id: Ids.OrderId };");
    const routes = await file(/\/sales-api\/routes\.ts$/);
    expect(routes).not.toContain("dispatchUnrouted");
  });

  it("is the dispatch functions alone: no context has a bus module", async () => {
    const paths = [...(await generateSystemFiles(SOURCE)).keys()];
    expect(paths.filter((p) => /(^|\/)bus\.ts$/.test(p))).toEqual([]);
  });

  // A timer raises an event, so its send stands in an `on` or a `create(e: …)`.
  const SENDERS: [string, string][] = [
    ["a command's create", "create(cmd: Begin) { send Orphan { note: cmd.note } }"],
    ["an event's create", "create(e: Ticked) by e.of { send Orphan { note: e.note } }"],
    ["a reaction", "on(e: Ticked) { send Orphan { note: e.note } }"],
  ];
  const sender = (body: string, catcher = "") => `system S {
  subdomain M {
    context C has handlers {
      aggregate Log { note: string  create(note: string) { note := note } }
      event Ticked { of: Log id, note: string }
      command Begin { note: string }
      command Orphan { note: string }
      ${catcher}
      workflow Run {${body.includes(" by ") ? " of: Log id" : ""}
        ${body}
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], resources: [st], port: 4000, serves: none }
}`;
  const codesOf = async (src: string) =>
    validateLoomModel(enrichLoomModel(lowerModel((await parseString(src)).model)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it.each(SENDERS)("refuses %s that sends a record nothing catches", async (_name, body) => {
    expect(await codesOf(sender(body))).toEqual(["loom.workflow-send-handler"]);
    expect(await codesOf(sender(body, "commandHandler Catch(cmd: Orphan) { }"))).toEqual([]);
  });
});
