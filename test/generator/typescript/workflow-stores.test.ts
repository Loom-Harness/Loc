// Which workflows get which openers, and which of them take a scope: absence and
// shape, which no booted leg can observe.  What the members do runs in
// `test/behavioral/workflow-stores.mjs`, on both adapters.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import { NODE_FILES, nodeModuleResolver } from "../../../src/generator/typescript/layout.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import { systemTablesOf } from "../../../src/ir/plan/system-tables.js";
import type { EnrichedBoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import { renderOutboxStore } from "../../../src/platform/hono/shared/outbox-store-builder.js";
import {
  buildWorkflowStoreFile,
  openWorkflowInstances,
  openWorkflowRun,
} from "../../../src/platform/hono/shared/workflow-store-builder.js";
import { buildLoomModel, enrichedContexts } from "../../_helpers/ir.js";

const FIXTURE = readFileSync("test/behavioral/workflow-stores.ddd", "utf8");
/** The same workflows with no tenancy: no tenant on a row, and none to state. */
const BARE = `
system Bare {
  subdomain Core {
    context Billing has handlers {
      aggregate Bill {
        label: string
        create(label: string) { label := label }
        operation charge(n: int) { emit Charged { bill: this.id, n: n } }
      }
      event Charged { bill: Bill id, n: int }
      channel Live { carries: [Charged]  delivery: broadcast  retention: ephemeral }
      workflow Tab {
        billId: Bill id
        total: int
        create(e: Charged) by e.bill { total := e.n }
      }
      workflow Poke { create(e: Charged) { send ChargeBill { id: e.bill, n: 1 } } }
    }
  }
  api BillingApi has routes(of: Core)
  storage primary { type: postgres }
  resource state { for: Billing, kind: state, use: primary }
  deployable d { platform: node  contexts: [Billing]  dataSources: [state]  serves: BillingApi  port: 4000 }
}
language Domain {
  term Bill { plural: Bills }
  term Tab { plural: Tabs }
  term Poke { plural: Pokes }
}`;

async function billing(source: string): Promise<EnrichedBoundedContextIR> {
  return enrichedContexts(await buildLoomModel(source)).find((c) => c.name === "Billing")!;
}

const args = (usingMikro: boolean) => ({ usingMikro, databaseOf: () => undefined });

/** The store as a file of the project, through the gate that refuses a table
 *  outside a store: opener with its parameters → its members. */
function openers(ctx: EnrichedBoundedContextIR, usingMikro: boolean): Record<string, string[]> {
  const out = new TsOutputMap("workflow stores", nodeModuleResolver([ctx]));
  out.set(NODE_FILES.workflowStore, buildWorkflowStoreFile(ctx, args(usingMikro))!);
  const text = out.assertFinal().get(NODE_FILES.workflowStore)!;
  return Object.fromEntries(
    text
      .split("\nexport function ")
      .slice(1)
      .map((body) => [
        body.slice(0, body.indexOf(") {") + 1),
        [...body.matchAll(/^ {4}(?:async )?(\w+)\(/gm)].map((m) => m[1]!),
      ]),
  );
}

describe("the workflow instances' store", () => {
  let owned: EnrichedBoundedContextIR;
  let bare: EnrichedBoundedContextIR;
  beforeAll(async () => {
    owned = await billing(FIXTURE);
    bare = await billing(BARE);
  });

  it.each([false, true])("opens a tenancy's instances for a caller (mikro: %s)", (mikro) => {
    const reads = "(db: Db, within: PrincipalScope<User>)";
    const runs = "(db: Db, within: PrincipalScope<User> | ReactionScope<User>)";
    expect(openers(owned, mikro)).toEqual({
      [`openTabInstances${reads}`]: ["all", "page", "get"],
      [`openTabRun${runs}`]: ["load", "predatesTenants", "save"],
      [`openJournalInstances${reads}`]: ["all", "page", "get"],
      [`openJournalRun${runs}`]: ["load", "predatesTenants", "append"],
      [`openNoticeInstances${reads}`]: ["all", "page", "get"],
      [`openNoticeRun${runs}`]: ["load", "predatesTenants", "save"],
      [`openDigestInstances${reads}`]: ["all", "page", "get"],
      [`openDigestRun${runs}`]: ["load", "predatesTenants", "append"],
    });
  });

  it.each([false, true])("takes no scope where rows carry no tenant (mikro: %s)", (mikro) => {
    // `Poke` keeps no instance, so it has no opener.
    expect(openers(bare, mikro)).toEqual({
      "openTabInstances(db: Db)": ["all", "page", "get"],
      "openTabRun(db: Db)": ["load", "save"],
    });
  });

  it("a call site passes a scope exactly where the opener takes one", () => {
    const tab = (ctx: EnrichedBoundedContextIR) => ctx.workflows.find((w) => w.name === "Tab")!;
    expect(spellMarkers(openWorkflowRun(tab(owned), "tx", "caller"))).toBe(
      "openTabRun(tx, caller)",
    );
    expect(spellMarkers(openWorkflowRun(tab(bare), "tx", "caller"))).toBe("openTabRun(tx)");
    expect(spellMarkers(openWorkflowInstances(tab(bare), "db", "caller"))).toBe(
      "openTabInstances(db)",
    );
  });

  it("is absent where no workflow keeps an instance", () => {
    const none = { ...bare, workflows: bare.workflows.filter((w) => w.name === "Poke") };
    expect(buildWorkflowStoreFile(none, args(false))).toBeUndefined();
  });
});

describe("the outbox's store", () => {
  it("asks for an isolation level only where a listener's workflow pins one", async () => {
    const loom = await buildLoomModel(FIXTURE);
    const deployable = loom.systems[0]!.deployables[0]!;
    const store = (usingMikro: boolean, pinned: boolean): string => {
      const out = new TsOutputMap("outbox store", nodeModuleResolver(enrichedContexts(loom)));
      const tables = systemTablesOf(deployable);
      out.set(NODE_FILES.outboxStore, renderOutboxStore({ usingMikro, tables, pinned }));
      return out.assertFinal().get(NODE_FILES.outboxStore)!;
    };
    const asks = [store(false, true), store(false, false), store(true, true)];
    expect(asks.map((text) => /isolation/i.test(text))).toEqual([true, false, false]);
  });
});
