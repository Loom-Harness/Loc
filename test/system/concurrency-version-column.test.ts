// The table of an aggregate's root has a `row_version INTEGER NOT NULL DEFAULT 1` column: on
// node always, on a frozen backend where the aggregate is `optimisticallyConcurrent`.  The
// column is derived once in the shared MigrationsIR builder (`stampCapabilityColumns`) and
// rendered as Postgres DDL (`sql-pg`) and as the Ecto migration.  Its default keeps the ADD
// COLUMN on a table that holds rows non-destructive.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const nodeSystem = (cap: string) => `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Customer ${cap} {
          email: string
          name: string
        }
      }
    }
    api SalesApi has routes(of: Sales)
    storage primarySql { type: postgres }
    resource ordState { for: Ordering, kind: state, use: primarySql }
    deployable api {
      platform: node
      contexts: [Ordering]
      resources: [ordState]
      serves: SalesApi
      port: 3001
    }
  }

language Domain { term Customer { plural: Customers } }
`;

const elixirSystem = (cap: string) => `
  system Shop {
    subdomain Sales {
      context Ordering has handlers {
        aggregate Customer ${cap} {
          email: string
          name: string
        }
      }
    }
    storage loomDb { type: postgres }
    resource orderingState { for: Ordering, kind: state, use: loomDb }
    deployable api {
      platform: elixir
      design: coreComponents
      contexts: [Ordering] resources: [orderingState]
    serves: none
    }
  }

language Domain { term Customer { plural: Customers } }
`;

const sqlOf = (files: Map<string, string>): string =>
  [...files.entries()]
    .filter(([p]) => p.endsWith(".sql"))
    .map(([, c]) => c)
    .join("\n");

describe("versioned → Postgres version column DDL", () => {
  it("emits `version INTEGER NOT NULL DEFAULT 1` on the state table", async () => {
    const files = await generateSystemFiles(nodeSystem("is optimisticallyConcurrent"));
    // Identifiers are quote-always in the DDL; assert quote-agnostically.
    expect(sqlOf(files)).toMatch(/"?row_version"? INTEGER NOT NULL DEFAULT 1/);
  });

  it("emits the same column without the capability", async () => {
    const files = await generateSystemFiles(nodeSystem(""));
    expect(sqlOf(files)).toMatch(/"?row_version"? INTEGER NOT NULL DEFAULT 1/);
  });
});

describe("versioned → Ecto version column", () => {
  it("adds the version column with default: 1 in the create migration", async () => {
    const files = await generateSystemFiles(elixirSystem("is optimisticallyConcurrent"));
    const migration = [...files.entries()].find(
      ([p]) => p.includes("priv/repo/migrations/") && p.endsWith("create_customers.exs"),
    )?.[1];
    expect(migration, "create_customers.exs").toBeDefined();
    expect(migration).toContain(":row_version");
    expect(migration).toContain("default: 1");
  });

  it("adds no version column without the capability", async () => {
    const files = await generateSystemFiles(elixirSystem(""));
    const migration = [...files.entries()].find(
      ([p]) => p.includes("priv/repo/migrations/") && p.endsWith("create_customers.exs"),
    )?.[1];
    expect(migration, "create_customers.exs").toBeDefined();
    expect(migration).not.toContain(":row_version");
  });
});
