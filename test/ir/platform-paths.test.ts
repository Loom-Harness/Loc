// `loom.route-path-reserved`: a modelled route keeps off the addresses the
// generated runtime answers itself.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { reservedAddressOf } from "../../src/util/platform-paths.js";

const CODE = "loom.route-path-reserved";

describe("reservedAddressOf", () => {
  it.each([
    ["/auth/login-history", "/api/auth"],
    ["/Auth/Login-history", "/api/auth"],
    ["/auth", "/api/auth"],
    ["/files", "/api/files"],
    ["/files/{key}/preview", "/api/files"],
    ["/realtime/x", "/api/realtime"],
    ["/audit_entries/sales/export", "/api/audit_entries"],
    ["/dead_letters/retry", "/api/dead_letters"],
    ["/access_records", "/api/access_records"],
    // A placeholder can spell the handshake.
    ["/{a}/{b}", "/api/auth/login"],
    ["/{a}/{b}/{c}", "/api/auth/login"],
    ["/{a}/refresh-all", "/api/auth/refresh"],
    ["/{a}x/{b}", "/api/auth/login"],
    // …the session probe, the event stream.
    ["/{x}/me", "/api/auth/me"],
    ["/{scope}/events", "/api/realtime/events"],
  ])("%s meets %s", (path, address) => {
    expect(reservedAddressOf(path)).toBe(address);
  });

  it.each([
    "/healthz",
    "/metrics",
    "/authors",
    "/filesets/{id}",
    "/orders/auth/login",
    "/{slug}",
    "/{tenant}/orders",
    "/{team}/members",
    "/{scope}/events/{id}",
    "/{tenant}/realtime/events",
    "/{tenant}/orders/{id}",
  ])("%s is free", (path) => {
    expect(reservedAddressOf(path)).toBeUndefined();
  });
});

const model = (o: { platform?: string; body?: string; routes?: string; plural?: string }) => `
system S {
  subdomain D { context C has handlers {
    aggregate Entry has crud { note: string }
    query History { }
    queryHandler History(q: History): int { return 1 }
    ${o.body ?? ""}
  } }
  api A has routes(of: D) { ${o.routes ?? ""} }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${o.platform ?? "node"} contexts: [C] dataSources: [st] serves: A port: 4000 }
}
language L { term Entry { plural: ${o.plural ?? "Entries"} } term Note { plural: Notes } }`;

async function refusals(source: string): Promise<string[]> {
  const { diagnostics } = await validate(source);
  return diagnostics.filter((d) => d.code === CODE).map((d) => d.message);
}

const AUDIT = "policy { read AuditEntry requires true }";

describe(CODE, () => {
  it.each([
    "node",
    "dotnet",
    "java",
    "python",
    "elixir design: coreComponents",
  ])("refuses a route under the sign-in address on %s", async (platform) => {
    const found = await refusals(
      model({ platform, routes: 'route GET "/auth/login-history" send C.History' }),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("served at '/api/auth/login-history'");
  });

  it("names the aggregate, once, whose plural gives it a reserved address", async () => {
    const found = await refusals(model({ plural: "Files" }));
    expect(found).toEqual([
      expect.stringContaining("aggregate 'Entry' would be served at '/api/files'"),
    ]);
  });

  it("allows the routes Loom writes for a built-in, printed or written out", async () => {
    expect(await refusals(model({ body: AUDIT }))).toEqual([]);
    const changes = "aggregate Note is changeAudited, optimisticallyConcurrent has crud { n: int }";
    expect(await refusals(model({ platform: "java", body: changes }))).toEqual([]);
    const written = `route GET "/audit_entries/c" send C.ListCAuditEntries
      route GET "/audit_entries/c/{id}" send C.GetCAuditEntryById`;
    expect(await refusals(model({ body: AUDIT, routes: written }))).toEqual([]);
  });

  it("refuses anything else under a built-in's address, a built-in's own read included", async () => {
    const at = (path: string, handler: string) =>
      refusals(model({ body: AUDIT, routes: `route GET "${path}" send C.${handler}` }));
    expect(await at("/audit_entries/c/export", "History")).toHaveLength(1);
    expect(await at("/audit_entries", "ListCAuditEntries")).toHaveLength(1);
    expect(await at("/audit_entries/other", "ListCAuditEntries")).toHaveLength(1);
  });
});
