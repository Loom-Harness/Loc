// A context lives in one database of its deployable.  Once its chain is
// recorded there, a model that puts it in another database is refused
// (`loom.migration-context-changes-database`): the chain would start over in
// an empty database and leave the rows behind.

import { describe, expect, it } from "vitest";
import {
  EMPTY_CHAIN,
  MigrationContextChangesDatabaseError,
} from "../../src/system/migration-chain.js";
import { pendingMigrations, recordPendingMigrations } from "../../src/system/migration-diff.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (billingOn: string, dataSources: string) => `
system P {
  subdomain D {
    context Sales with scaffoldHandlers {
      aggregate Order with crudish { ref: string }
      repository Orders for Order
    }
    context Billing with scaffoldHandlers {
      aggregate Bill with crudish { amt: int }
      repository Bills for Bill
    }
  }
  api DApi with scaffoldApi(of: D)
  storage main { type: postgres }
  storage ledger { type: postgres }
  resource ss { for: Sales, kind: state, use: main }
  resource bs { for: Billing, kind: state, use: ${billingOn} }
  deployable shop { platform: node, contexts: [Sales, Billing], serves: DApi, dataSources: [${dataSources}], port: 3000 }
}`;

async function recorded(src: string) {
  const loom = await buildLoomModel(src);
  return {
    entries: recordPendingMigrations(loom, EMPTY_CHAIN, { name: "initial", now: "20260101000000" }),
  };
}

describe("loom.migration-context-changes-database", () => {
  it("records the database of each context of a host with several", async () => {
    const chain = await recorded(model("ledger", "ss, bs"));
    const by = Object.fromEntries(chain.entries.map((e) => [e.module, e.database]));
    expect(by.Sales).toBe("shop");
    expect(by.Billing).toBe("shop_ledger");
  });

  it("refuses a context moved to another database of its deployable", async () => {
    const chain = await recorded(model("main", "ss, bs"));
    const moved = await buildLoomModel(model("ledger", "ss, bs"));
    expect(() => pendingMigrations(moved, chain)).toThrow(MigrationContextChangesDatabaseError);
    expect(() => pendingMigrations(moved, chain)).toThrow(
      /'Billing'.*database 'shop'.*'shop_ledger'/,
    );
  });

  it("refuses reordering the databases, which renames them", async () => {
    const chain = await recorded(model("ledger", "ss, bs"));
    const reordered = await buildLoomModel(model("ledger", "bs, ss"));
    expect(() => pendingMigrations(reordered, chain)).toThrow(MigrationContextChangesDatabaseError);
  });

  it("keeps a context in its database when another database is added", async () => {
    const chain = await recorded(model("main", "ss, bs"));
    const grown = await buildLoomModel(
      model("main", "ss, bs, ns")
        .replace(
          "  deployable shop",
          "  resource ns { for: Notes, kind: state, use: ledger }\n  deployable shop",
        )
        .replace(
          "    context Billing with scaffoldHandlers {",
          "    context Notes with scaffoldHandlers {\n      aggregate Note with crudish { text: string }\n      repository Notes for Note\n    }\n    context Billing with scaffoldHandlers {",
        )
        .replace("contexts: [Sales, Billing]", "contexts: [Sales, Billing, Notes]"),
    );
    expect(() => pendingMigrations(grown, chain)).not.toThrow();
  });
});
