// node/Hono emission of a query-time projection `from <Workflow>` — the read
// goes to the workflow's saga-state table (`db.select().from(schema.<wf>)`), NOT
// a (non-existent) workflow repository.  The `where` pushes to SQL; the `select`
// projects instance fields off each row.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
  system S {
    subdomain D { context C has handlers {
      aggregate Order is optimisticallyConcurrent { total: int  operation place() { emit OrderPlaced { order: id } } }
      event OrderPlaced { order: Order id }
      event Paid { order: Order id }
      workflow Fulfil {
        orderId: Order id
        attempts: int = 0
        create(p: OrderPlaced) by p.order { emit Paid { order: p.order } }
      }
      projection ActiveFulfils {
        orderId: Order id
        attempts: int
        from Fulfil as f where f.attempts > 0
        select orderId = f.orderId, attempts = f.attempts
      }
    }}
  api DApi has routes(of: D)
    storage primary { type: postgres }
    resource cState { for: C, kind: state, use: primary }
    deployable api { platform: node  contexts: [C]  resources: [cState]  port: 3000 serves: DApi }
  }
`;

let cache: Map<string, string> | undefined;
async function routes(): Promise<string> {
  cache ??= await generateSystemFiles(withPlurals(SRC));
  const k = [...cache.keys()].find((key) => key.endsWith("host/query-projections.store.ts"));
  expect(k, "query-projections.ts not emitted").toBeDefined();
  return cache.get(k!)!;
}

describe("node/Hono projection `from <Workflow>` emission", () => {
  it("reads the saga-state table directly (no workflow repository)", async () => {
    const r = await routes();
    expect(r).toContain(
      "const rows = await db.select().from(schema.fulfils).where(gt(schema.fulfils.attempts, 0));",
    );
    // A workflow has no repository — the broken `<Wf>Repository` reference must
    // never be emitted.
    expect(r).not.toContain("FulfilRepository");
  });

  it("imports the Drizzle operator the `where` needs", async () => {
    const r = await routes();
    expect(r).toMatch(/import \{[^}]*\bgt,[^}]*\} from "drizzle-orm";/);
  });

  it("projects instance fields off each row", async () => {
    await routes();
    const r = [...cache!].find(([k]) => k.endsWith("host/query-projections.wire.ts"))![1];
    expect(r).toContain("r: typeof schema.fulfils.$inferSelect");
    expect(r).toContain("orderId: r.orderId");
    expect(r).toContain("attempts: r.attempts");
  });
});
