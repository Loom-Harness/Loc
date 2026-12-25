// drizzle — real PersistenceAdapter for hono (F6a).  Verifies the
// adapter returns non-empty Lines for every method that wraps an
// existing TypeScript/Hono emit fn.  Parallel of dotnet-efcore.test.ts;
// today the orchestrator (`src/platform/hono/shared/emit.ts`) still calls
// the underlying emit fns directly, so the byte-identical gate is the
// existing typescript-generator fixture suite — this file proves the
// adapter contract is wired through to real output.

import { describe, expect, it } from "vitest";
import type { EmitCtx } from "../../src/generator/_adapters/index.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { EnrichedBoundedContextIR } from "../../src/ir/types/loom-ir.js";
import {
  drizzlePersistenceAdapterFor,
  emitDrizzleSchema,
} from "../../src/platform/hono/shared/adapters/drizzle-persistence.js";
import { BACKEND_PINS } from "../../src/platform/hono/v5/pins.js";
import { adaptersFor, availableAdapterNames } from "../../src/platform/resolve-adapters.js";
import { parseValid } from "../_helpers/parse.js";
import { theSystem } from "../_helpers/system-view.js";

const SRC = `
system Sys {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent {
        name: string
      }
      criterion OrdersByName(name: string) of Order = this.name == name
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable api {
    platform: node
    contexts: [Orders]
    dataSources: [ordersState]
    port: 3000
    serves: none
}
}

language Domain { term Order { plural: Orders } }
`;

/** A drizzle adapter over the registered `node@v5` pins. */
const drizzlePersistenceAdapter = drizzlePersistenceAdapterFor(BACKEND_PINS);

async function buildCtx(): Promise<EmitCtx> {
  const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
  const sys = theSystem(loom);
  const deployable = sys.deployables.find((d) => d.platform === "node")!;
  const all: EnrichedBoundedContextIR[] = sys.subdomains.flatMap((s) => s.contexts);
  const contexts = all.filter((c) => deployable.contextNames.includes(c.name));
  return { deployable, contexts, sys, migrations: [] };
}

describe("drizzle PersistenceAdapter (real)", () => {
  it("is registered as the hono drizzle persistence adapter", () => {
    const resolved = adaptersFor("node")!.persistence.drizzle;
    expect(resolved.name).toBe("drizzle");
    // Built from the v5 pins: the same deps as an adapter over those pins.
    const ctx = {} as EmitCtx;
    expect(resolved.emitProjectDeps(ctx)).toEqual(drizzlePersistenceAdapter.emitProjectDeps(ctx));
    // One adapter object per surface, not one per menu read.
    expect(adaptersFor("node")!.persistence.drizzle).toBe(resolved);
  });

  it("is a REAL adapter, not a reserved stub (no stub-throw)", () => {
    // See the sibling note in dotnet-efcore.test.ts: the `supports(...)`
    // probes this replaces exercised a method nothing in src/ called.
    expect(availableAdapterNames("node", "persistence")).toContain("drizzle");
    expect(typeof drizzlePersistenceAdapter.emitProjectDeps).toBe("function");
  });

  it("emitProjectDeps returns drizzle + pg deps + devDeps as JSON lines", () => {
    const ctx = {} as EmitCtx;
    const lines = drizzlePersistenceAdapter.emitProjectDeps(ctx);
    const joined = lines.join("\n");
    expect(joined).toContain('"drizzle-orm":');
    expect(joined).toContain('"pg":');
    expect(joined).toContain('"drizzle-kit":');
    expect(joined).toContain('"@types/pg":');
  });

  // NOTE: the emitConnectionSetup / emitRepository / emitMigrations / emitOutbox
  // adapter methods were removed as never-invoked scaffolding (M-T9.2 / M-T6.10);
  // the connection block still ships as the exported DRIZZLE_CONNECTION_SETUP
  // const (spliced by emit.ts), and buildRepositoryFile / emitTypescriptMigrations
  // run through the real orchestrator path + emitDrizzleSchema below.

  it("emitDrizzleSchema helper wraps renderSchema for the merged contexts", async () => {
    const ctx = await buildCtx();
    const lines = emitDrizzleSchema(ctx);
    const joined = lines.join("\n");
    // Drizzle schema declares one `pgTable` per aggregate.
    expect(joined).toContain('from "drizzle-orm/pg-core"');
    expect(joined).toContain("orders");
  });
});
