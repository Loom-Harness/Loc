// A command handler that calls a provenanced operation on a row it saves INSIDE a
// block — a `for-each` iteration, an `if let` branch — must drain that row's
// lineage into `provenance_records` where the binding is still in scope, right
// after its save.  The exit flush only sees `savesAtExit`, so without the
// block-level flush those writes are silently dropped.
//
// String tier: the `if let` arm's wiring, which no booted leg observes; the loop's
// rows are read back in `test/behavioral/handler-history.mjs`.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const model = `
system OrderingSystem {
  subdomain Ordering {
    context Ordering has handlers {
      aggregate Order is optimisticallyConcurrent {
        reference: string
        total: int provenanced
        create(reference: string, total: int)
        operation reprice(price: int) { total := price }
      }
      criterion RefIs(r: string) of Order = reference == r
      retrieval ByRef(r: string) of Order {
        where RefIs(r)
      }
      command RepriceAll { ref: string  price: int }
      commandHandler RepriceAll(cmd: RepriceAll) {
          let xs = Order.all(ByRef(cmd.ref))
          for o in xs {
            o.reprice(cmd.price)
          }
      }
      command RepriceOne { orderId: Order id  price: int }
      commandHandler RepriceOne(cmd: RepriceOne) {
          if let o = Order.find(cmd.orderId) {
            o.reprice(cmd.price)
          } else {
            notFound
          }
      }
    }
  }
  api OrderingApi has routes(of: Ordering)
  storage primary { type: postgres }
  resource orderingState { for: Ordering, kind: state, use: primary }
  deployable d { platform: node, contexts: [Ordering], dataSources: [orderingState], port: 4000 serves: OrderingApi }
}`;

/** The body of one record's dispatch function. */
async function dispatchOf(record: string): Promise<string> {
  const files = await generateSystemFiles(withPlurals(model));
  const src = files.get("d/ordering/dispatch.ts") ?? "";
  const start = src.indexOf(`function dispatch${record}(`);
  expect(start, `dispatch${record} emitted`).toBeGreaterThan(-1);
  return src.slice(start, src.indexOf("\n}\n", start));
}

const FLUSH =
  "o\\.reprice\\(cmd\\.price\\);\\s*await orders\\.save\\(o\\);\\s*const orderLineage = o\\.drainLineage\\(\\);\\s*for \\(const entry of orderLineage\\) \\{\\s*const reqCtx = requestContext\\(\\);\\s*await tx\\.insert\\(schema\\.provenanceRecordsOf\\.Ordering\\.Order\\)";

describe("node command handler — provenance flush for a save inside a block", () => {
  it.each([
    ["RepriceAll", "for \\(const o of xs\\) \\{"],
    ["RepriceOne", "if \\(o !== null\\) \\{"],
  ])("%s drains the row's lineage right after its save, inside the block", async (record, open) => {
    expect(await dispatchOf(record)).toMatch(new RegExp(`${open}[^}]*\\}\\);[\\s\\S]*?${FLUSH}`));
  });
});
