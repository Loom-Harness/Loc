// F58 / M-T6.60 — a command-triggered `create` on a STATE-BEARING workflow
// emitted an unbound receiver on all five backends.
//
//   workflow Fulfillment {
//     orderId: Order id            // correlation field
//     status: string               // saga state
//     create(orderId: Order id) { status := "Pending" }
//   }
//
// parses `0 error(s), 0 warning(s)` and emitted `this.status = "Pending"` inside
// a Hono arrow function (TS2683), `this.Status` on a .NET handler with no such
// member, `this.setStatus(...)` on a Java service class without it,
// `self._status` in a module-level python `async def`, and an unbound `state` in
// the Elixir `with`-chain.  Each backend already emitted the saga-state row
// (table, POCO/entity/Row/Ecto.Schema) and already loaded-or-allocated it
// correctly on the EVENT-triggered path — only the COMMAND path skipped it, so
// the row was never created either and a later `on` reactor logged
// `event_unrouted` forever.
//
// The fix threads the same load-or-allocate / bind / save-at-exit seam the
// reactor path uses (`thisName: "state"`) through the command route on every
// backend.  The correlation key is the create param that name-matches the
// correlation field — the command-side twin of the reactor's omitted-`by` rule.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked, generateSystemFiles } from "../_helpers/index.js";
import { workflowText } from "../_helpers/node-layout.js";

const SRC = (deployable: string) => `
system Acme {
  subdomain Ops {
    context Fulfil has handlers {
      aggregate Order has crud {
        sku: string
      }
      workflow Fulfillment {
        orderId: Order id
        status: string
        create(orderId: Order id) {
          status := "Pending"
        }
      }
    }
  }
  api FulfilApi has routes(of: Ops)
  storage primarySql { type: postgres }
  resource fState { for: Fulfil, kind: state, use: primarySql }
  deployable api {
    ${deployable}
    contexts: [Fulfil]
    dataSources: [fState]
    serves: FulfilApi
    port: 8080
  }
}
`;

const fileEndingWith = async (deployable: string, suffix: string): Promise<string> => {
  const files = await generateSystemFiles(SRC(deployable));
  if (suffix.endsWith("host/workflows.ts")) return workflowText(files);
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix))?.[1];
  expect(hit, `file ending ${suffix}`).toBeDefined();
  return hit as string;
};

describe("command-triggered create on a state-bearing workflow (F58)", () => {
  it("Hono binds the loaded saga row, not `this`", async () => {
    const wf = await fileEndingWith("platform: node", "host/workflows.ts");
    // The defect: `this` inside the route's arrow function.
    expect(wf).not.toContain("this.status");
    // Loaded by the correlation param, allocated, then written through.
    expect(wf).toContain(
      "const started = (await openFulfillmentRun(work).load(orderId)) !== undefined;",
    );
    expect(wf).toContain("const state: FulfillmentState = {");
    expect(wf).toContain('state.status = "Pending";');
    // The row is persisted, so a later `on` reactor can route to it.
    expect(wf).toContain("await openFulfillmentRun(work).save(state);");
  });
});

// ---------------------------------------------------------------------------
// An UNCORRELATED state-bearing command workflow — state fields, no id-shaped
// one — keeps no instance row, so a create that assigns its state wrote a value
// nothing could ever read (python rendered a request-scoped scratch that
// persisted nothing; node / .NET / java / elixir an unbound receiver).  It is
// refused at phase ⑦ instead, on every backend alike.
const UNCORRELATED = `
system Acme {
  subdomain Ops {
    context Fulfil has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        sku: string
      }
      workflow Fulfillment {
        note: string
        status: string
        create(sku: string) {
          status := "Pending"
        }
      }
    }
  }
  api FulfilApi has routes(of: Ops)
  storage primarySql { type: postgres }
  resource fState { for: Fulfil, kind: state, use: primarySql }
  deployable api {
    platform: python
    contexts: [Fulfil]
    dataSources: [fState]
    serves: FulfilApi
    port: 8080
  }
}
`;

describe("an uncorrelated command workflow that writes state", () => {
  it("is refused with loom.workflow-uncorrelated-state-write", async () => {
    const loom = await buildLoomModelUnchecked(UNCORRELATED, "the subject is the refusal itself");
    const codes = validateLoomModel(loom).map((d) => d.code);
    expect(codes).toContain("loom.workflow-uncorrelated-state-write");
  });

  it("is refused when the write sits only inside a match arm", async () => {
    const inArm = UNCORRELATED.replace(
      'status := "Pending"',
      'let found = Order.find(OrderById(sku))\n          match found {\n            Order o => { status := "Pending" }\n            else => { }\n          }',
    );
    expect(inArm).not.toBe(UNCORRELATED);
    const loom = await buildLoomModelUnchecked(inArm, "the subject is the refusal itself");
    const codes = validateLoomModel(loom).map((d) => d.code);
    expect(codes).toContain("loom.workflow-uncorrelated-state-write");
  });
});

// ---------------------------------------------------------------------------
// The SECOND spelling of the correlation rule, and the residue the name-match
// rule above left behind (F58 / M-T6.62).
//
// `create start(order: Order id) { orderId := order … }` — the create takes a
// differently-named param and ASSIGNS the correlation field from it.  It is
// the shape `test/generator/workflow-instance-gate.test.ts` drives on all five
// backends, so the whole instance-gate matrix was asserting against output
// that does not compile:
//
//   node    `this.orderId = order;`             module-scope arrow (TS2683)
//   dotnet  `this.OrderId = command.Order;`     handler class, no such member
//   java    `this.setOrderId(order);`           service class, no such method
//   elixir  `%{state | order_id: order}`        `state` unbound (and `order`
//                                               too — the param destructure's
//                                               collector had no `assign` arm)
//   python  `self = SimpleNamespace(...)`       SILENT: the write landed in a
//                                               request-scoped scratch, the
//                                               saga row was never inserted,
//                                               and /instances stayed empty
//
// `commandCreateCorrelationParam` now accepts this spelling too (the key is a
// value already in hand before the body runs), so the same load-or-allocate /
// bind / save seam applies with no new emitter path.
const ASSIGNED = (deployable: string) => `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud { code: string }
      workflow Fulfilment {
        orderId: Order id
        stage: string
        create start(order: Order id) {
          orderId := order
          stage := "started"
        }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  deployable d {
    ${deployable}
    contexts: [Orders]
    dataSources: [ordersState]
    serves: SalesApi
    port: 8080
  }
}
`;

const assignedFile = async (deployable: string, suffix: string): Promise<string> => {
  const files = await generateSystemFiles(ASSIGNED(deployable));
  if (suffix.endsWith("host/workflows.ts")) return workflowText(files);
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix))?.[1];
  expect(hit, `file ending ${suffix}`).toBeDefined();
  return hit as string;
};

describe("a create that ASSIGNS the correlation field from a param (F58 residue)", () => {
  it("Hono keys the row off the assigned param, not `this`", async () => {
    const wf = await assignedFile("platform: node", "host/workflows.ts");
    expect(wf).not.toContain("this.orderId");
    expect(wf).toContain(
      "const started = (await openFulfilmentRun(work).load(order)) !== undefined;",
    );
    expect(wf).toContain("const state: FulfilmentState = {");
    expect(wf).toContain('state.stage = "started";');
    expect(wf).toContain("await openFulfilmentRun(work).save(state);");
  });
});
