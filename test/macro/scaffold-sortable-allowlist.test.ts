// M-T1.36 F4 — the scaffolded SERVER-paged list marked every column
// `sortable:`, but the backend validates `?sort=` against `sortableFields`
// (src/ir/util/sortable-fields.ts): the `version` token, `mask unless` fields,
// optional / reference / provenanced columns are refused (a 400 on node's
// `z.enum`).  The macro now marks exactly the whitelisted columns; this pins
// the frontend's header set EQUAL to the server's accepted set over one
// aggregate that exercises every exclusion.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

const DDD = `
system SortShop {
  roles { admin }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales { context Orders has handlers {
    enum Tier { Gold, Silver }
    aggregate Customer is optimisticallyConcurrent has crud {
      name: string
      tier: Tier
      salary: money mask unless currentUser.role == admin
      joined: datetime
      ownerRef: Customer id?
      active: bool
      nick: string?
      tierMaybe: Tier?
      score: int provenanced
      derived display: string = name
    }
  } }
  api SalesApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: Orders, kind: state, use: db }
  ui WebApp has scaffold(subdomains: [Sales], api: [SalesApi]) { }
  deployable api { platform: node, contexts: [Orders], dataSources: [st], serves: SalesApi, port: 8080, auth: required }
  deployable web { platform: web design: mantine, targets: api, ui: WebApp { SalesApi: api }, port: 3000 }
}`;

describe("scaffold list sortable columns = server sort whitelist (F4)", () => {
  it("marks exactly the columns the server's `?sort=` enum accepts", async () => {
    const files = await generateSystemFiles(withPlurals(DDD));
    const serverEnum = [...files.values()]
      .map((c) => c.match(/sort: z\.enum\(\[([^\]]*)\]\)/))
      .find((m) => m)?.[1];
    expect(serverEnum).toBeDefined();
    const accepted = serverEnum!
      .split(",")
      .map((s) => JSON.parse(s.trim()) as string)
      .filter((s) => s !== "");
    const list = files.get("web/src/pages/customers/list.tsx")!;
    const headers = [...list.matchAll(/setSortKey\("(\w+)"\)/g)].map((m) => m[1]);
    expect(accepted).toEqual(["id", "name", "tier", "joined", "active"]);
    // The `display` label links the row (no raw-id column) and sorts by the one
    // field it reads, `name`; every other sortable header is a whitelisted
    // data column.
    expect(headers).toEqual(["name", "tier", "joined", "active"]);
    for (const h of headers) expect(accepted).toContain(h);
    // …while every other list column still RENDERS (the `version` token is
    // transport-only and is not a list column at all — M-T3.4; the list is
    // capped, so `score` falls past the cap and lives on Detail only).
    for (const col of ["Salary", "Owner Ref", "Nick"]) expect(list).toContain(`"${col}"`);
  });
});
