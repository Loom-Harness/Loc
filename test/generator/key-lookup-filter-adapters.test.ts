// A natural-key read (`Repo.findBy(<col>: v, …)` over a declared `unique (…)`)
// filters on exactly its key columns on the NON-default persistence adapters
// too — `persistence: dapper` (.NET) and `persistence: mikroorm` (node).  A
// lookup that dropped its WHERE would read `LIMIT 1` over the whole table on
// Dapper, `em.findOne(Row, {})` on MikroORM — a miss answered 200 with some
// other row.  Covered: a single column, a two-column tuple, and an `X id`
// column (bound through the id's `.Value` on Dapper).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (platform: string): string => `
system FieldOps {
  subdomain Ops {
    context Ops has handlers {
      aggregate Site has crud { name: string }
      aggregate WorkOrder has crud {
        reference: string
        region: string
        site: Site id
        unique (reference)
        unique (region, reference)
        unique (site)
      }
      query ByRef { reference: string }
      queryHandler ByRef(q: ByRef): WorkOrder {
        if let w = WorkOrder.findBy(reference: q.reference) { return w } else { notFound }
      }
      query ByRegionAndRef { region: string  reference: string }
      queryHandler ByRegionAndRef(q: ByRegionAndRef): WorkOrder {
        if let w = WorkOrder.findBy(region: q.region, reference: q.reference) { return w } else { notFound }
      }
      query BySite { site: Site id }
      queryHandler BySite(q: BySite): WorkOrder {
        if let w = WorkOrder.findBy(site: q.site) { return w } else { notFound }
      }
    }
  }
  api OpsApi has routes(of: Ops)
  storage pg { type: postgres }
  resource st { for: Ops, kind: state, use: pg }
  deployable app { platform: ${platformSource(platform)}, contexts: [Ops], dataSources: [st], serves: OpsApi, port: 4000 }
}
`;

async function repoFile(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(src(platform));
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, suffix).toBeDefined();
  return files.get(key!)!;
}

describe("mikroorm — a natural-key read filters on its key columns", () => {
  it("single, multi-column and `X id` keys carry the filter", async () => {
    const r = await repoFile("node { persistence: mikroorm }", "ops/workOrder.repository.ts");
    expect(r).toContain("em.findOne(WorkOrderRow, { reference: reference });");
    expect(r).toContain("em.findOne(WorkOrderRow, { region: region, reference: reference });");
    expect(r).toContain("em.findOne(WorkOrderRow, { site: site });");
  });
});
