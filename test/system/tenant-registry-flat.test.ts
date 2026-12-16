// Gate for D-TENANCY-FLAT, D-TENANCY-REGISTRY (docs/decisions).
// The `tenantRegistry` capability is a marker: it provides no field, so the
// registry flows through the shared MigrationsIR + wire projection like any
// other aggregate, with no self-reference, no hierarchy column and no
// materialized-path column.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { nodeFile } from "../_helpers/node-layout.js";

const SRC = `
  system Billder {
    user { id: guid  tenantId: string }
    tenancy by user.tenantId of Organization
    subdomain Platform {
      context Accounts with scaffoldHandlers {
        aggregate Organization {
          name: string
          implements tenantRegistry
        }
        repository Organizations for Organization { }
      }
    }
    api PlatformApi with scaffoldApi(of: Platform)
    storage primary { type: postgres }
    resource accountsState { for: Accounts, kind: state, use: primary }
    deployable api {
      platform: node
      contexts: [Accounts]
      dataSources: [accountsState]
      serves: PlatformApi
      port: 3001
      auth: required
    }
  }
`;

describe("tenantRegistry — the registry is flat", () => {
  // Absence: no tier boots a column that is not there.
  it("emits no `parent` column, FK or index for the registry", async () => {
    const files = await generateSystemFiles(SRC);
    const sql = [...files.entries()].find(
      ([p]) => p.endsWith(".sql") && p.includes("migrations"),
    )?.[1];
    expect(sql).toBeDefined();
    expect(sql!).not.toContain('"parent"');
    expect(sql!).not.toContain("organizations_parent_idx");
  });

  it("emits no materialized-path column, index or field anywhere", async () => {
    const files = await generateSystemFiles(SRC);
    for (const [path, text] of files) {
      expect(text, path).not.toMatch(/data_key|dataKey/);
    }
  });

  it("the registry's create takes `name` and no `parent`", async () => {
    const files = await generateSystemFiles(SRC);
    const domain = nodeFile(files, "api/domain/organization.ts")!;
    expect(domain).toMatch(/static create\(input: \{ name: string \}/);
  });
});
