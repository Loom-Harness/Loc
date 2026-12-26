// The outbox dispatcher of a MikroORM app takes durable events on the transaction it is
// handed.  That a save runs in one transaction, and its events commit with the row, is
// booted: `test/behavioral/repository-work.mjs`.  No app of that check has a durable
// channel, so the dispatcher's half is read here.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";

/** A DURABLE channel (`retention: work`) on the mikro adapter — the only shape
 *  in which the outbox tier is emitted at all. */
const DURABLE_CHANNEL_SYS = `
  system CS {
    subdomain Sales { context Orders has handlers {
      aggregate Order is optimisticallyConcurrent {
        status: string
        operation place() {
          precondition status == "Draft"
          status := "Placed"
          emit OrderPlaced { order: id, at: now() }
        }
      }
      published event OrderPlaced { order: Order id, at: datetime }
      channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: work }
    }}
    api OrdersApi has routes(of: Sales)
    storage pg { type: postgres }
    storage bus { type: rabbitmq }
    resource ordersState { for: Orders, kind: state, use: pg }
    channelSource lifecycleBus { for: Lifecycle, use: bus }
    deployable d {
      platform: node { persistence: mikroorm }
      contexts: [Orders]
      dataSources: [ordersState]
      channels: [lifecycleBus]
      serves: OrdersApi
      port: 4000
    }
  }`;

describe("the mikroorm outbox dispatcher", () => {
  it("records a durable event on the transaction of the save", async () => {
    const files = await generateSystemFiles(DURABLE_CHANNEL_SYS);
    const k = [...files.keys()].find((key) => key.endsWith("host/workflows.ts"));
    expect(k, "workflows.ts not emitted").toBeDefined();
    const wf = files.get(k!)!;
    // The mikro half of the tier had ONLY the `dispatch` arm, so the repository's
    // optional-chained call resolved to undefined and every durable event fell
    // through to the after-commit path — where `dispatch` inserted the row on a
    // fork with no ambient transaction to keep.
    expect(wf).toContain("async recordDurable(events: readonly Events.DomainEvent[], tx: unknown)");
    expect(wf).toContain("const txEm = tx as EntityManager;");
    expect(wf).toContain("await txEm.insert(LoomOutboxRow, {");
    // The non-durable events come back for in-process delivery, exactly as on
    // drizzle — the hook is a capture, not a swallow.
    expect(wf).toContain("return events.filter((e) => !DURABLE_EVENT_TYPES.has(e.type));");
  });
});
