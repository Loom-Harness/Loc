// Which workflows get which openers, and that each takes a `work` alone: absence and
// shape, which no booted leg can observe.  What the members do runs in
// `test/behavioral/workflow-stores.mjs`, on both adapters.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { NODE_FILES, nodeModuleResolver } from "../../../src/generator/typescript/layout.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import { systemTablesOf } from "../../../src/ir/plan/system-tables.js";
import type { EnrichedBoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import { renderOutboxStore } from "../../../src/platform/hono/shared/outbox-store-builder.js";
import { buildWorkflowStoreFile } from "../../../src/platform/hono/shared/workflow-store-builder.js";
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

const args = (usingMikro: boolean) => ({
  usingMikro,
  databaseOf: () => undefined,
  refsOf: () => [],
});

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

  it.each([
    false,
    true,
  ])("tells a row from before tenants where rows carry one (mikro: %s)", (mikro) => {
    const on = "(work: Work<StoreCaller>)";
    expect(openers(owned, mikro)).toEqual({
      [`openTabInstances${on}`]: ["all", "page", "get"],
      [`openTabRun${on}`]: ["load", "predatesTenants", "save"],
      [`openJournalInstances${on}`]: ["all", "page", "get"],
      [`openJournalRun${on}`]: ["load", "predatesTenants", "append"],
      [`openNoticeInstances${on}`]: ["all", "page", "get"],
      [`openNoticeRun${on}`]: ["load", "predatesTenants", "save"],
      [`openDigestInstances${on}`]: ["all", "page", "get"],
      [`openDigestRun${on}`]: ["load", "predatesTenants", "append"],
    });
  });

  it.each([false, true])("and not where they carry none (mikro: %s)", (mikro) => {
    // `Poke` keeps no instance, so it has no opener.
    expect(openers(bare, mikro)).toEqual({
      "openTabInstances(work: Work<StoreCaller>)": ["all", "page", "get"],
      "openTabRun(work: Work<StoreCaller>)": ["load", "save"],
    });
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
      out.set(
        NODE_FILES.outboxStore,
        renderOutboxStore({ usingMikro, tables, pinned, together: new Map() }),
      );
      return out.assertFinal().get(NODE_FILES.outboxStore)!;
    };
    const asks = [false, true].flatMap((mikro) => [store(mikro, true), store(mikro, false)]);
    expect(asks.map((text) => /isolation/i.test(text))).toEqual([true, false, true, false]);
  });
});
