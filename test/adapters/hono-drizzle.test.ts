// drizzle — real PersistenceAdapter for hono (F6a).  Verifies the
// adapter returns non-empty Lines for every method that wraps an
// existing TypeScript/Hono emit fn.  Parallel of dotnet-efcore.test.ts;
// today the orchestrator (`src/platform/hono/shared/emit.ts`) still calls
// the underlying emit fns directly, so the byte-identical gate is the
// existing typescript-generator fixture suite — this file proves the
// adapter contract is wired through to real output.

import { describe, expect, it } from "vitest";
import type { EmitCtx } from "../../src/generator/_adapters/index.js";
import { drizzlePersistenceAdapterFor } from "../../src/platform/hono/shared/adapters/drizzle-persistence.js";
import { BACKEND_PINS } from "../../src/platform/hono/v5/pins.js";
import { adaptersFor, availableAdapterNames } from "../../src/platform/resolve-adapters.js";

/** A drizzle adapter over the registered `node@v5` pins. */
const drizzlePersistenceAdapter = drizzlePersistenceAdapterFor(BACKEND_PINS);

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
  // run through the real orchestrator path.
});
