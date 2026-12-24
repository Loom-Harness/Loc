// A save a handler body runs inside a branch drains the saved aggregate's
// provenance lineage into `provenance_records` in the same transaction, as the
// aggregate's own operation route does.  The route `routes` writes for a
// provenanced operation answering a union saves in the success arm of the
// matched result, so that is where its lineage must be drained.
//
// String tier: `provenance_records` is written by the app and read by nothing
// it serves (a field's wire lineage is computed from the row in memory), so no
// booted request can tell a drained lineage from a dropped one.
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
system Depot {
  subdomain Ops {
    context Yard has handlers {
      error NotFound { resource: string }
      aggregate Parcel is optimisticallyConcurrent, has crud {
        weight: int
        total: int provenanced
        operation retotal(n: int): int or NotFound {
          if n < 0 { fail NotFound { resource: "n" } }
          total := n * weight
          return total
        }
      }
    }
  }
  api YardApi has routes(of: Ops)
  storage primary { type: postgres }
  resource yardState { for: Yard, kind: state, use: primary }
  deployable d { platform: node contexts: [Yard] dataSources: [yardState] serves: YardApi port: 4000 }
}`;

describe("a handler save inside a branch drains its lineage", () => {
  it("the matched result's success arm saves and then records the lineage", async () => {
    const files = await generateSystemFiles(withPlurals(SRC));
    const key = [...files.keys()].find((k) => k.endsWith("yard/dispatch.ts"));
    expect(key, "no dispatch module").toBeDefined();
    const src = files.get(key!)!;
    const start = src.indexOf("export async function dispatchRetotalParcelCommand(");
    expect(start, "no retotal dispatch").toBeGreaterThan(-1);
    const fn = src.slice(start, src.indexOf("\nexport ", start + 1));
    const save = fn.indexOf("await parcels.save(parcel);");
    const drain = fn.indexOf("parcel.drainLineage()");
    expect(save, "the success arm saves").toBeGreaterThan(-1);
    expect(drain, "the save drains no lineage").toBeGreaterThan(save);
    expect(fn).toContain("await tx.insert(schema.provenanceRecordsOf.Yard.Parcel).values({");
  });
});
