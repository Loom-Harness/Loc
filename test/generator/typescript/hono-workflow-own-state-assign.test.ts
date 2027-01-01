// Workflow own-state mutation (workflow.md, "handle = own-state mutation") on
// Hono.  A `field := value` in a workflow `create`/`handle`/`on` body that
// targets one of the workflow's OWN state fields writes onto the loaded
// correlation-state row (`state.<field>`), which `save<Wf>` flushes at handler
// exit — NOT an aggregate `this`.
//
// A MONEY compound (`total -= money(…)`) renders the Decimal method
// (`state.total.minus(…)`), which only works if `state.total` IS a `Decimal`
// on every path into the body — including a reactor's, which runs on a row
// RELOADED from Postgres, where both adapters hand a `numeric` back as text.
// So the pin is the persistence-boundary codec, not the arithmetic spelling:
// the state type carries the domain form, load converts text → `Decimal`,
// save converts back at the fixed scale, and a fresh row starts at a `Decimal`
// zero.  The runtime proof is `corpus/workflow-create-state` (a reactor
// `credit -= …` on the reloaded row, read back at "7.0000", node and mikroorm).
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { workflowText } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = (persistence: string) => `
  system S {
    subdomain C {
      context C has handlers {
        aggregate Order {
          status: string
          operation place() { status := "Placed"  emit OrderPlaced { order: id, at: now() } }
        }
        event OrderPlaced { order: Order id, at: datetime }
        channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
        workflow OrderFulfillment {
          orderId: Order id
          attempts: int = 0
          total: money = money("0.00")
          rate: decimal = 0
          create(p: OrderPlaced) by p.order { attempts += 1  total -= money("5.00")  rate += 0.5 }
        }
      }
    }
    api A has routes(of: C)
    storage pg { type: postgres }
    resource sagaState { for: C, kind: state, use: pg }
    deployable d { platform: node${persistence}  contexts: [C]  resources: [sagaState]  serves: A  port: 4000 }
  }
`;

const workflows = async (persistence: string): Promise<{ wf: string; store: string }> => {
  const files = await generateSystemFiles(withPlurals(SRC(persistence)));
  const at = (suffix: string): string =>
    [...files.entries()].find(([k]) => k.endsWith(suffix))?.[1] ?? "";
  return { wf: workflowText(files), store: at("/host/workflows.store.ts") };
};

describe("Hono workflow own-state — numeric state crosses the persistence boundary typed", () => {
  // MikroORM's row class declares a nullable column as a required `| null`; its
  // state makes those optional, as drizzle's insert type does.
  const nullable = (test: string): string =>
    `[K in keyof OrderFulfillmentRow as null extends OrderFulfillmentRow[K] ? ${test}]`;
  for (const [label, persistence, rowType] of [
    ["drizzle", "", "typeof schema.orderFulfillments.$inferInsert"],
    [
      "mikroorm",
      " { persistence: mikroorm }",
      `{ ${nullable("never : K")}: OrderFulfillmentRow[K] } & { ${nullable("K : never")}?: OrderFulfillmentRow[K] }`,
    ],
  ] as const) {
    it(`${label}: load decodes, save encodes, a fresh row starts at the domain zero`, async () => {
      const { wf, store } = await workflows(persistence);
      expect(store).toContain(
        `type OrderFulfillmentState = Omit<${rowType}, "total" | "rate"> & { total: Decimal; rate: number; orderId: Ids.OrderId };`,
      );
      expect(store).toContain(
        'return { ...(row as typeof row & Pick<OrderFulfillmentState, "orderId">), total: new Decimal(row.total), rate: Number(row.rate) };',
      );
      expect(store).toContain(
        `const row = { ...state, total: storedMoney(state.total), rate: storedDecimal(state.rate) };`,
      );
      expect(wf).toContain('total: new Decimal("0.00"), rate: 0 }');
      const start = wf.slice(wf.indexOf("orderFulfillmentStartOrderPlaced"));
      expect(start).toContain('state.total = state.total.minus(new Decimal("5.00"));');
    });
  }
});
