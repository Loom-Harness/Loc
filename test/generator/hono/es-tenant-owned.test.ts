// A `tenantOwned` event-sourced aggregate on node (`stream-tenancy.ts`): the
// stream carries its tenant as stored-event metadata.  The event log gains the
// `tenant_id` metadata column, a new stream is stamped from the
// principal, every stream load and list is scoped by the generated
// `<agg>StreamScope` helper, an append carries the loaded stream's tenant
// forward, and the dispatch runs in the stream tenant's event origin (the
// CloudEvents `tenantid`).  A `crossTenant` stream keeps the
// unscoped shape.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/index.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { nodeFile } from "../../_helpers/node-layout.js";

const FIXTURE = fs.readFileSync(
  path.resolve(__dirname, "../../e2e/fixtures/ts-build/es-tenant-owned.ddd"),
  "utf8",
);

function file(files: Map<string, string>, suffix: string): string {
  const hit = [...files.entries()].find(([k]) => k.endsWith(suffix));
  if (hit) return hit[1];
  // A node path names its file in the pre-split layout; `nodeFile` finds it
  // (and joins a barrel's per-context pieces).
  const dep = [...files.keys()].find((k) => k.endsWith("/host/app.ts"))?.split("/host/")[0];
  const moved = dep === undefined ? undefined : nodeFile(files, `${dep}/${suffix}`);
  if (moved === undefined) throw new Error(`no generated file ending in ${suffix}`);
  return moved;
}

const CROSS_TENANT = `system X {
  user { id: guid  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    tenancy using Org
    context C has handlers {
      event Opened is tenantOwned { ledger: Ledger id }
      aggregate Ledger persistedAs: eventLog {
        opened: bool
        create open() { emit Opened { ledger: id } }
        apply(e: Opened) { opened := true }
      }
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: C, kind: eventLog, use: pg }
  resource st2 { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st, st2] serves: A port: 4000 auth: required tenant: user.tenantId }
}`;

describe("node: a tenantOwned event-sourced stream carries and scopes its tenant", async () => {
  const files = await generateSystemFiles(FIXTURE);
  const ledgerRepo = file(files, "db/repositories/ledger-repository.ts");
  const bookRepo = file(files, "db/repositories/book-repository.ts");
  const scopes = file(files, "db/read-scopes.ts");

  it("the event log carries the tenant metadata column (migration + drizzle schema)", () => {
    const sql = [...files.entries()]
      .filter(([k]) => k.includes("/migrations/") && k.endsWith(".sql"))
      .map(([, v]) => v)
      .join("\n");
    const log = sql.slice(sql.indexOf("main_events"));
    expect(log).toMatch(/"tenant_id" UUID NOT NULL/);
    // Absence check: tenancy is flat, the log carries no hierarchy-path column.
    expect(log).not.toContain("data_key");
    const schema = file(files, "db/schema.ts");
    expect(schema).toContain(`tenant: uuid("tenant_id").notNull(),`);
    expect(schema).not.toContain("data_key");
  });

  it("the stream scope helper renders the tenancy restriction over the metadata column", () => {
    expect(scopes).toContain("export function ledgerStreamScope(");
    expect(scopes).toContain(
      'drops(use, "tenantOwned") ? undefined : and((whose(use).operatingTenant != null ? sql`true` : sql`false`), eq(schema.mainEvents.tenant, whose(use).operatingTenant))',
    );
    expect(scopes).toContain("export function bookStreamScope(");
  });

  it("the by-id load is scoped — a foreign tenant's stream is not found (404)", () => {
    expect(ledgerRepo).toContain(
      `.where(and(eq(schema.mainEvents.streamType, "Ledger"), eq(schema.mainEvents.streamId, id as string), ledgerStreamScope({ by: this.#work.caller })))`,
    );
    // getById — the command (append) load — rides findById.
    expect(ledgerRepo).toMatch(/async getById[\s\S]*?this\.findById\(id\)/);
    expect(ledgerRepo).toContain("inst._adoptStreamTenant({ tenant: rows[0].tenant });");
  });

  it("the list load is scoped, and adopts each stream's tenant", () => {
    expect(ledgerRepo).toContain(
      "private async _loadAll(scope: ReturnType<typeof ledgerStreamScope> | null = ledgerStreamScope({ by: this.#work.caller }) ?? null)",
    );
    expect(ledgerRepo).toContain(
      `.where(and(eq(schema.mainEvents.streamType, "Ledger"), scope ?? undefined))`,
    );
    expect(ledgerRepo).toContain("inst._adoptStreamTenant(stream.meta);");
    expect(ledgerRepo).not.toMatch(/this\._loadAll\(null\)/);
  });

  it("an `ignoring tenantOwned` read loads unscoped, and only that read", () => {
    expect(bookRepo).toMatch(/IgnoringTenantOwned[\s\S]*?this\._loadAll\(null\)/);
    expect(bookRepo.match(/this\._loadAll\(null\)/g)?.length).toBe(1);
  });

  it("a new stream is stamped from the principal; an append carries the stream's tenant", () => {
    expect(ledgerRepo).toContain("const meta = ledger._streamVersion === 0");
    expect(ledgerRepo).toContain(
      "? ledger._applyInsertStamps(stampInsertLedger({ tenant: ledger.tenant }, stampedBy(this.#work.caller)))",
    );
    expect(ledgerRepo).toContain(": { tenant: ledger.tenant };");
    expect(ledgerRepo).toMatch(/data: eventToData\(event\),\s*\.\.\.meta,/);
    expect(ledgerRepo).toContain(`import { stampInsertLedger } from "../platform/audit-stamp";`);
  });

  it("the events are raised for the stream's tenant (channel envelope tenantid)", () => {
    // Another tenant's stream is a delivery between tenants: `raisedBy` leaves the user
    // behind (`test/platform/hono-callers.test.ts`).
    expect(ledgerRepo).toContain(
      'await work.raise(raisedBy(work.caller, pending, ledger.tenant, { aggregate: "Ledger", id: ledger.id as string }));',
    );
  });

  it("the domain class adopts the metadata onto its tenantOwned fields", () => {
    const domain = file(files, "domain/ledger.ts");
    expect(domain).toContain("_adoptStreamTenant(meta: { tenant: string | null }): void {");
  });
});

describe("node: a shared event-sourced stream stays unscoped", async () => {
  const files = await generateSystemFiles(CROSS_TENANT);
  it("no metadata columns, no stream scope, no stamp", () => {
    const repo = file(files, "db/repositories/ledger-repository.ts");
    expect(repo).not.toContain("StreamScope");
    expect(repo).not.toContain("_adoptStreamTenant");
    expect(repo).toContain("private async _loadAll(): Promise<LoadedLedger[]>");
    expect(file(files, "db/schema.ts")).not.toContain("tenant_id");
  });
});

describe("node `persistence: mikroorm`: a tenantOwned event-sourced stream is refused, not emitted unscoped", () => {
  it("raises loom.target-unsupported#tenant-owned-event-sourced", async () => {
    const loom = await buildLoomModel(
      FIXTURE.replace("platform: node", "platform: node { persistence: mikroorm }"),
    );
    const refusals = validateLoomModel(loom).filter((d) => d.code === "loom.target-unsupported");
    expect(refusals.map((d) => d.source).sort()).toEqual([
      "Main/aggregate Book",
      "Main/aggregate Ledger",
    ]);
    expect(refusals[0]!.message).toContain("persistence: mikroorm");
  });
});
