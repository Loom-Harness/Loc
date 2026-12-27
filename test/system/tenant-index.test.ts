// Derived `tenant_id` read index (docs/tenancy.md, 1b-tail): every
// `tenantOwned` aggregate's generated reads prefix on `tenant_id = <claim>`,
// so the MigrationsIR builder derives a non-unique `<table>_tenant_id_idx` on
// any of the aggregate's tables that physically carries the column.  The
// registry (id-keyed) and document/eventLog shapes (field lives in the
// blob/stream, no column) get none.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

const tenancySystem = (aggregates: string) => `
  system Shop {
    user { id: guid  tenantId: Organization id }
    auth { provider: keycloak  enforcement: opt }
    subdomain Sales {
      tenancy using Organization
      context Ordering has handlers {
        ${aggregates}
        aggregate Organization { name: string }
      }
    }
    api SalesApi has routes(of: Sales)
    storage primarySql { type: postgres }
    resource ordState { for: Ordering, kind: state, use: primarySql }
    deployable api {
      platform: node
      contexts: [Ordering]
      dataSources: [ordState]
      serves: SalesApi
      port: 3001
      auth: required
      tenant: user.tenantId
    }
  }
`;

const sqlOf = (files: Map<string, string>): string =>
  [...files.entries()]
    .filter(([p]) => p.endsWith(".sql"))
    .map(([, c]) => c)
    .join("\n");

describe("tenantOwned → derived tenant_id index DDL", () => {
  it("derives a non-unique `(tenant_id, id)` index on a tenantOwned aggregate", async () => {
    const files = await generateSystemFiles(
      withPlurals(tenancySystem(`aggregate Invoice is tenantOwned { number: string }`)),
    );
    const sql = sqlOf(files);
    // Ordered on the primary key behind the tenant: a tenant's page
    // (`WHERE tenant_id = $1 ORDER BY id`) is an index range scan.
    expect(sql).toMatch(
      /CREATE INDEX "?invoices_tenant_id_id_idx"? ON \S+ \("?tenant_id"?, "?id"?\)/,
    );
    expect(sql).not.toMatch(/CREATE UNIQUE INDEX "?invoices_tenant_id_id_idx"?/);
  });

  it("derives none for the registry or a crossTenant aggregate (no tenant_id column)", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        tenancySystem(
          `aggregate Invoice is tenantOwned { number: string }
         aggregate Plan { code: string }`,
        ),
      ),
    );
    const sql = sqlOf(files);
    expect(sql).not.toMatch(/organizations_tenant_id/);
    expect(sql).not.toMatch(/plans_tenant_id/);
  });

  it("derives nothing from a tenant field an author wrote by hand", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        tenancySystem(
          `aggregate Invoice {
            number: string
            tenant: Organization id
            filter this.tenant == currentTenant
            unique (number)
          }`,
        ),
      ),
    );
    const sql = sqlOf(files);
    expect(sql).toMatch(/"invoices"[^;]*"tenant_id" UUID NOT NULL/);
    expect(sql).not.toMatch(/invoices_tenant_id_id_idx/);
    // The key is the author's: unique across tenants.
    expect(sql).toMatch(/CREATE UNIQUE INDEX "?invoices_number_uq"? ON \S+ \("?number"?\)/);
  });

  it("rides MigrationsIR into the Ecto migration on the elixir backend", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        tenancySystem(`aggregate Invoice is tenantOwned { number: string }`).replace(
          "platform: node",
          "platform: elixir design: coreComponents",
        ),
      ),
    );
    const exs = [...files.entries()]
      .filter(([p]) => p.endsWith(".exs"))
      .map(([, c]) => c)
      .join("\n");
    expect(exs).toMatch(/create index\(:invoices, \[:tenant_id, :id\]/);
  });

  // Absence: rows carry `tenant` only, so no materialized-path index exists.
  it("derives no `data_key` index on any table", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        tenancySystem(
          `aggregate Invoice is tenantOwned { number: string }
         aggregate Plan { code: string }`,
        ),
      ),
    );
    expect(sqlOf(files)).not.toMatch(/data_key/);
  });

  it("does not duplicate a hand-declared single-column unique (tenant) index", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        tenancySystem(`aggregate Invoice is tenantOwned { number: string  unique (tenant) }`),
      ),
    );
    const sql = sqlOf(files);
    // The unique index covers the prefix; no extra plain index derived.
    expect(sql).toMatch(/invoices_tenant_id_uq/);
    expect(sql).not.toMatch(/invoices_tenant_id_id_idx/);
  });

  it("derives the index on a TPH shared table whose tenantOwned stance is only on a subtype", async () => {
    const files = await generateSystemFiles(
      withPlurals(
        tenancySystem(
          `abstract aggregate Asset { label: string }
         aggregate Car extends Asset is tenantOwned { wheels: int }`,
        ),
      ),
    );
    expect(sqlOf(files)).toMatch(
      /CREATE INDEX "?assets_tenant_id_id_idx"? ON \S+ \("?tenant_id"?, "?id"?\)/,
    );
  });
});
