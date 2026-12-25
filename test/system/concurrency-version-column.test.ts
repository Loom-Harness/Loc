// The state table of an aggregate that applies `optimisticallyConcurrent` carries a
// `version INTEGER NOT NULL DEFAULT 1` column (optimistic concurrency), whether
// or not it writes `is optimisticallyConcurrent` — the expander auto-applies the capability.
// The column is derived ONCE in the shared MigrationsIR builder
// (migrations-builder.ts, gated on `aggregateIsVersioned`) and rendered by every
// backend that owns schema migrations: Postgres DDL via `sql-pg` (TS/.NET/Java/
// Python) and the Ecto migration for Phoenix.  The `DEFAULT 1` is what keeps the
// ADD COLUMN non-destructive (a NOT NULL add WITH a default doesn't trip the
// destructive-migration gate).  Only event-sourced aggregates lack the state
// column — the (stream_id, version) stream is their concurrency control.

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
      dataSources: [ordState]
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
      contexts: [Ordering] dataSources: [orderingState]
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

  it("emits no version column without the capability", async () => {
    const files = await generateSystemFiles(nodeSystem(""));
    expect(sqlOf(files)).not.toContain("row_version");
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
