// Tenant-scoped folded projections on every backend (`fold-tenancy.ts`).  A
// fold over `tenantOwned` producers' events (`Totals`) reads the event's tenant
// from its metadata — the dispatching frame's event origin — stamps the row
// with `tenant_id`, keys it by `(tenant_id, <key>)`, and every read
// route applies the tenant floor against the request principal.  A fold over
// shared events only (`Bookings`) keeps the unscoped shape.  On node the corpus
// cases `event-tenant` and `tenant-source` state that over HTTP, so only the
// table's shape is read here.
//
// Also the event-origin accuracy folds depend on: a buffered dispatch runs in
// the frame the event was raised in (dotnet `DomainEventDeferral`, node
// `platform/delivery.ts`, python `PostCommitDispatcher`, java's after-commit
// reactor listener).

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFiles, generateSystemFilesPyRoles } from "../_helpers/index.js";
import { nodeFile } from "../_helpers/node-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const FIXTURE = fs.readFileSync(
  path.resolve(__dirname, "../e2e/fixtures/ts-build/fold-tenant-scoped.ddd"),
  "utf8",
);

/** A frozen backend refuses a stream or a folded row that names another aggregate's row, so
 *  there `Acct` raises both events of `Totals`; the fold is the same. */
const frozenOn = (platform: string): string =>
  (
    [
      ["platform: node", `platform: ${platform}`],
      [/event Opened .*\n/, ""],
      ["Deposited is tenantOwned { ledger: Ledger id, ", "Deposited is tenantOwned { "],
      [
        "operation pay(",
        "operation deposit(amount: int) { emit Deposited { acct: id, amount: amount } }\n        operation pay(",
      ],
      [/ {6}aggregate Ledger [\s\S]*?\n {6}\}\n/, ""],
      [/ {6}workflow topUp [\s\S]*?\n {6}\}\n/, ""],
    ] as const
  ).reduce((text, [from, to]) => {
    const replaced = text.replace(from, to);
    if (replaced === text) throw new Error(`the fixture has no '${from}'`);
    return replaced;
  }, FIXTURE);
const on = (platform: string): string => frozenOn(platformSource(platform));

function file(files: Map<string, string>, suffix: string): string {
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  if (hit) return hit[1];
  // A node path names its file in the pre-split layout; `nodeFile` finds it
  // (and joins a barrel's per-context pieces).
  const dep = dotnetPaths(files, "/host/app.ts")[0]?.split("/host/")[0];
  const moved = dep === undefined ? undefined : nodeFile(files, `${dep}/${suffix}`);
  if (moved === undefined) throw new Error(`no generated file ending in ${suffix}`);
  return moved;
}

/** The block of `text` from the first line containing `start` up to the next
 *  line containing `end` (exclusive). */
function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  if (from < 0) throw new Error(`no '${start}'`);
  const to = text.indexOf(end, from + start.length);
  return text.slice(from, to < 0 ? undefined : to);
}

describe("node (drizzle): tenant-scoped fold", async () => {
  const files = await generateSystemFiles(FIXTURE);
  const schema = file(files, "db/schema.ts");

  it("the migration keys the fold row by (tenant_id, key)", () => {
    const sql = [...files.entries()]
      .filter(([k]) => k.includes("/migrations/") && k.endsWith(".sql"))
      .map(([, v]) => v)
      .join("\n");
    const totals = between(sql, `"totalses"`, ");");
    expect(totals).toContain(`"tenant_id" UUID NOT NULL`);
    // Absence check: tenancy is flat, the row carries no hierarchy-path column.
    expect(totals).not.toContain("data_key");
    expect(totals).toMatch(/PRIMARY KEY \("tenant_id", "acct_id"\)/);
    expect(between(sql, `"bookingses"`, ");")).not.toContain("tenant_id");
  });

  it("the drizzle table carries the tenant column under a composite key", () => {
    const totals = between(schema, "export const totalses", "}));");
    expect(totals).toContain(`tenantId: uuid("tenant_id").notNull(),`);
    expect(totals).toContain("primaryKey({ columns: [table.tenantId, table.acct] })");
    expect(between(schema, "export const bookingses", "});")).not.toContain("tenantId");
  });
});

describe("dotnet (EF Core): tenant-scoped fold", async () => {
  const files = await generateSystemFiles(on("dotnet"));
  const handler = file(files, "Application/Workflows/TotalsOnPaidHandler.cs");
  const reads = file(files, "Infrastructure/Persistence/MainProjectionReads.cs");

  it("the fold reads the event origin, keys and stamps the row", () => {
    expect(handler).toContain("var origin = global::Api.Kernel.User.CurrentEventOrigin();");
    expect(handler).toContain("FindAsync(x => x.TenantId == tenant && x.Acct == key");
    expect(handler).toContain(
      "state = new TotalsRow { Acct = key, TenantId = tenant, Paid = 0, Deposited = 0 };",
    );
  });

  it("every read applies the floor against the principal", () => {
    const list = between(reads, "ListTotalsRowsAsync(", "GetTotalsRowAsync(");
    expect(list).toContain(".Where(r => r.TenantId == scope)");
    expect(between(reads, "GetTotalsRowAsync(", "BookingsWire(")).toContain(
      "r.Acct == key2 && r.TenantId == scope",
    );
    expect(between(reads, "ListBookingsRowsAsync(", "GetBookingsRowAsync(")).not.toContain(
      "__scope0",
    );
    expect(between(reads, "GetBookingsRowAsync(", "\n    }\n")).not.toContain("__scope0");
  });

  it("a deferred dispatch re-enters the frame the event was raised in", () => {
    const common = [...files.entries()].find(([, v]) =>
      v.includes("class DomainEventDeferral"),
    )![1];
    expect(common).toContain("scope._buffered.Add((dispatcher, ev, RequestContext.Current));");
    expect(common).toContain("RequestContext.Enter(frame)");
  });
});

describe("dotnet (Dapper): tenant-scoped fold", async () => {
  const files = await generateSystemFiles(frozenOn("dotnet { persistence: dapper }"));
  const ports = file(files, "Infrastructure/Persistence/DapperPersistencePorts.cs");
  const reads = file(files, "Infrastructure/Persistence/MainProjectionReads.cs");

  it("upserts on (tenant_id, acct) and scopes both reads", () => {
    expect(ports).toContain("ON CONFLICT (tenant_id, acct) DO UPDATE SET");
    expect(reads).toContain("FROM totalses WHERE tenant_id = @scope0");
    expect(reads).toContain("WHERE acct = @key AND tenant_id = @scope0");
    expect(ports).toContain("ON CONFLICT (plan) DO UPDATE SET");
  });
});

describe("python: tenant-scoped fold", async () => {
  const files = await generateSystemFilesPyRoles(on("python"));
  const schema = file(files, "app/db/schema.py");
  const dispatch = file(files, "app/dispatch.py");
  const routes = file(files, "app/http/projection_routes.py");

  it("the row carries tenant_id in its composite key", () => {
    const row = between(schema, "class TotalsRow", "\n\n\n");
    expect(row).toContain("tenant_id: Mapped[str] = mapped_column(Text, primary_key=True)");
    // Absence check: tenancy is flat, the row carries no hierarchy-path column.
    expect(row).not.toContain("data_key");
  });

  it("the fold reads the event origin, keys and stamps the row", () => {
    const fold = between(dispatch, "async def _proj_totals_paid", "await session.flush()");
    expect(fold).toContain(`tenant = origin.get("tenant")`);
    expect(fold).toContain("await _load_totals(session, key, tenant)");
    expect(fold).toContain("state = TotalsRow(acct=key, tenant_id=tenant, paid=0, deposited=0)");
  });

  it("every read applies the floor; the exempt fold does not", () => {
    const list = between(routes, "async def read_totals_rows(", "async def read_totals_row(");
    expect(list).toContain(
      "select(TotalsRow).where(TotalsRow.tenant_id == str(current_user.tenant_id))",
    );
    expect(between(routes, "async def read_totals_row(", "def totals_wire(")).toContain(
      "select(TotalsRow).where(TotalsRow.acct == key, TotalsRow.tenant_id == str(current_user.tenant_id))",
    );
    expect(between(routes, "async def read_bookings_row(", "def bookings_wire(")).toContain(
      "return await session.get(BookingsRow, key)",
    );
  });
});

describe("java: tenant-scoped fold", async () => {
  const files = await generateSystemFiles(on("java"));
  const dispatcher = file(files, "/MainEventListener.java");
  const reads = file(files, "/MainProjectionReads.java");

  it("the fold reads the event origin, keys and stamps the row", () => {
    const fold = between(dispatcher, "public void onTotalsOnPaid", "\n    }\n");
    expect(fold).toContain("var origin = com.loom.api.platform.auth.User.currentEventOrigin();");
    expect(fold).toContain(
      "totalsRowRepository.findByTenantAndKey(tenant, key).orElseGet(() -> TotalsRow.allocate(tenant, key));",
    );
  });

  it("every read applies the floor against the principal", () => {
    const tenant = "String.valueOf(currentUserAccessor.user().tenantId())";
    expect(reads).toContain(`totalsRowRepository.findAllByTenant(${tenant})`);
    expect(reads).toContain(`totalsRowRepository.findByTenantAndKey(${tenant}, new AcctId(key))`);
    expect(reads).toContain("bookingsRowRepository.findAll()");
  });
});

describe("elixir: tenant-scoped fold", async () => {
  const files = await generateSystemFiles(on("elixir"));
  const fold = file(files, "/projections/totals/on_paid.ex");
  const reads = file(files, "/main/projection_reads.ex");

  it("the fold reads the event origin, keys and stamps the row", () => {
    expect(fold).toContain("origin = ApiWeb.Platform.Auth.current_event_origin() || %{}");
    expect(fold).toContain(
      "RepoRecords.get_by(Api.Main.Projections.TotalsRow, acct: key, tenant_id: tenant)",
    );
    expect(fold).toContain(
      "nil -> %Api.Main.Projections.TotalsRow{acct: key, tenant_id: tenant, paid: 0, deposited: 0}",
    );
  });

  it("every read applies the floor; the exempt fold does not", () => {
    expect(reads).toContain("where: r.tenant_id == ^scope0");
    expect(reads).toContain("acct: key, tenant_id: scope0");
    expect(reads).toContain("Api.Platform.RepoRecords.all(Api.Main.Projections.BookingsRow)");
  });
});
