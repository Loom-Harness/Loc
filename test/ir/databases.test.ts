// A deployable's databases: one per Postgres storage its database bindings
// use, the first named after the deployable; each context in the database of
// its `kind: state` binding, else the first; the deployable chain applied in
// every database and a context chain in its own.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { chainHistories, migrationChains } from "../../src/ir/plan/migration-chains.js";
import type { MigrationsIR } from "../../src/ir/types/migrations-ir.js";
import { contextDatabase, databasesOf, systemDatabases } from "../../src/ir/util/databases.js";
import { parseString } from "../_helpers/parse.js";

const SRC = (resources: string, dataSources: string) => `
system P {
  subdomain D {
    context Orders with scaffoldHandlers {
      aggregate Order with crudish { name: string }
      repository Orders for Order
    }
    context Billing with scaffoldHandlers {
      aggregate Invoice with crudish { total: int }
      repository Invoices for Invoice
    }
    context Notes with scaffoldHandlers {
      aggregate Note with crudish { text: string }
      repository Notes for Note
    }
  }
  api DApi with scaffoldApi(of: D)
  storage main { type: postgres }
  storage ledger { type: postgres }
  storage ev { type: kafka }
${resources}
  deployable shopSvc { platform: node, contexts: [Orders, Billing, Notes], serves: DApi, dataSources: [${dataSources}], port: 3000 }
}`;

async function system(resources: string, dataSources: string) {
  const { model } = await parseString(SRC(resources, dataSources), { validate: false });
  const loom = enrichLoomModel(lowerModel(model));
  const sys = loom.systems[0]!;
  return { sys, d: sys.deployables[0]! };
}

type Sys = Awaited<ReturnType<typeof system>>["sys"];

/** One generation with a step per chain: what `chainHistories` keeps. */
function oneGenerationEach(sys: Sys): MigrationsIR[] {
  return migrationChains(sys).map(
    (u) =>
      ({ chain: u.kind, module: u.name, version: "1", steps: [{}] }) as unknown as MigrationsIR,
  );
}

describe("databasesOf / contextDatabase", () => {
  it("gives a deployable on one storage its one database, named after it", async () => {
    const { sys, d } = await system(
      "  resource os { for: Orders, kind: state, use: main }\n  resource bs { for: Billing, kind: state, use: main }",
      "os, bs",
    );
    expect(databasesOf(sys, d)).toEqual([{ name: "shop_svc", storage: "main", primary: true }]);
    expect(systemDatabases(sys)).toEqual(["shop_svc"]);
  });

  it("gives each further Postgres storage its own database, in dataSources order", async () => {
    const { sys, d } = await system(
      [
        "  resource os { for: Orders, kind: state, use: main }",
        "  resource bs { for: Billing, kind: state, use: ledger }",
        "  resource be { for: Billing, kind: eventLog, use: ev }",
      ].join("\n"),
      "os, bs, be",
    );
    expect(databasesOf(sys, d)).toEqual([
      { name: "shop_svc", storage: "main", primary: true },
      { name: "shop_svc_ledger", storage: "ledger", primary: false },
    ]);
    expect(systemDatabases(sys)).toEqual(["shop_svc", "shop_svc_ledger"]);
    expect(contextDatabase(sys, d, "Orders")?.name).toBe("shop_svc");
    expect(contextDatabase(sys, d, "Billing")?.name).toBe("shop_svc_ledger");
    // No state binding of its own: the first database.
    expect(contextDatabase(sys, d, "Notes")?.name).toBe("shop_svc");
  });

  it("applies the deployable chain in every database and a context chain in its own", async () => {
    const { sys } = await system(
      "  resource os { for: Orders, kind: state, use: main }\n  resource bs { for: Billing, kind: state, use: ledger }",
      "os, bs",
    );
    const chains = chainHistories(sys, oneGenerationEach(sys));
    const by = Object.fromEntries(chains.map((c) => [`${c.kind}:${c.name}`, c.databases]));
    expect(by["deployable:shopSvc"]).toEqual(["shop_svc", "shop_svc_ledger"]);
    expect(by["context:Orders"]).toEqual(["shop_svc"]);
    expect(by["context:Billing"]).toEqual(["shop_svc_ledger"]);
    expect(by["context:Notes"]).toEqual(["shop_svc"]);
  });

  it("names no databases on a chain whose host has one", async () => {
    const { sys } = await system("  resource os { for: Orders, kind: state, use: main }", "os");
    for (const c of chainHistories(sys, oneGenerationEach(sys)))
      expect(c.databases).toBeUndefined();
  });
});
