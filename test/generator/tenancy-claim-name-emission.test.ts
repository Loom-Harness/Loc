// Cross-backend emission gate for the tenancy claim NAME.
//
// `tenancy by user.<claim>` takes any claim name.  The `tenantOwned` floor and
// stamp anchor on the operating tenant (`currentTenant`), whose home
// value each backend's switch gate reads off the DECLARED claim — so a fixture
// that names its claim `tenantId` cannot tell a backend binding the declaration
// from one reaching for the default.
//
// This pins the emitted result on all five backends: what a compile cannot see
// is a backend whose gate reads the tenant field's name off the principal
// instead of the declared claim (on a typed backend that is a compile error, on a
// dynamic one a per-request 500 — neither is in the corpus).
//
// Both halves matter, so both are asserted:
//   - the ROW column stays `tenant_id` (the capability owns it), and
//   - the PRINCIPAL side is the operating tenant, homed on the declaration (`orgId`).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inlineDapperScope } from "../_helpers/dapper-scope.js";
import { inlineDrizzleScope } from "../_helpers/drizzle-scope.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const FIXTURE = readFileSync("test/fixtures/corpus/tenancy-claim-name.ddd", "utf8");
const src = (platform: string) => FIXTURE.replace("__PLATFORM__", platformSource(platform));

/** Concatenated contents of every emitted file whose path matches. */
async function emitted(platform: string, match: RegExp): Promise<string> {
  const files = await generateSystemFiles(src(platform));
  const hits = [...files.entries()].filter(([p]) => match.test(p));
  expect(hits.length, `no emitted file matched ${match} for ${platform}`).toBeGreaterThan(0);
  return hits.map(([, c]) => inlineDrizzleScope(files, inlineDapperScope(c))).join("\n");
}

describe("tenancy claim name — emitted principal reads follow the declaration", () => {
  it("node: the floor and stamp read the operating tenant, homed on the DECLARED claim", async () => {
    const repo = await emitted("node", /invoice\.repository\.ts$/);
    expect(repo).toContain("eq(schema.invoices.tenant, userOf(this.#work.caller).operatingTenant)");
    expect(repo).not.toContain(").tenantId)");
    const stamp = await emitted("node", /audit-stamp\.ts$/);
    expect(stamp).toContain("tenant: currentUser.operatingTenant");
    const gate = await emitted("node", /auth\/middleware\.ts$/);
    expect(gate).toContain(
      "const homeTenant: string | null = claims.orgId ? String(claims.orgId) : null;",
    );
  });

  it("every backend keeps the ROW column named `tenant_id` (the capability owns it)", async () => {
    // The declaration renames the CLAIM, never the column — a backend that
    // followed the claim on both sides would emit a schema that disagrees with
    // the shared MigrationsIR.  Emitted DDL is snake_case on every backend.
    for (const platform of ["node", "python", "java", "dotnet", "elixir"] as const) {
      const files = await generateSystemFiles(src(platform));
      // .NET emits EF migrations as `.cs`; the SQL backends as `.sql`/`.exs`.
      const migration = [...files.entries()].find(
        ([p]) =>
          /\.(sql|exs|cs)$/.test(p) &&
          /migrat/i.test(p) &&
          !p.includes("/deployables/") &&
          !/Migrations\.cs$/.test(p),
      );
      expect(migration, `${platform}: no migration emitted`).toBeDefined();
      expect(migration![1], platform).toContain("tenant_id");
      expect(migration![1], platform).not.toContain("org_id");
    }
  });
});

// ─── The realtime room key (A2) ─────────────────────────────────────────────
//
// The four SSE backends key their per-tenant rooms off the PRINCIPAL, and all
// four spelled `tenantId` literally — the row column, not the claim.  Under
// this fixture's `tenancy by user.orgId` that member does not exist on the
// emitted `User` shape: .NET/Java fail to compile, python raises per publish,
// and node reads `undefined` through its cast, so every connection joins no
// room and every tenant-scoped event degrades to a cross-tenant broadcast.
// The claim now rides the shared plan (`realtimeRoomPlan`), cased per backend.

describe("realtime room key — the SSE backends read the DECLARED claim", () => {
  it("node: the connect-time room key reads `orgId`, a frame's the event's origin", async () => {
    const rt = await emitted("node", /host\/realtime\.ts$/);
    expect(rt).toContain("type RoomPrincipal = { operatingTenant?: unknown; orgId?: unknown };");
    expect(rt).toContain("(origin as EventOrigin | null)?.tenant");
    expect(rt).not.toContain("tenantId");
  });

  // The A4 half, asserted on the emitted artefact rather than the plan: the
  // fixture's `InvoiceReminderSent` carries no `<Agg> id`, so the id-reference
  // classifier put it in the GLOBAL set and streamed one tenant's invoice
  // number to every connected tenant.
  it("an id-less event out of the tenant-owned context is tenant-scoped, not global", async () => {
    const rt = await emitted("node", /host\/realtime\.ts$/);
    expect(rt).toContain(
      'const TENANT_SCOPED_EVENT_TYPES: ReadonlySet<string> = new Set(["InvoiceIssued", "InvoiceReminderSent"]);',
    );
    // With no id reference the ticket degrades to the `type` alone.
    expect(rt).toContain("InvoiceReminderSent: [],");
  });
});
