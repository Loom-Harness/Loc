import {
  ChainOrderCycle,
  chainHistories,
  chainKey,
  chainPasses,
  migrationChains,
} from "../ir/plan/migration-chains.js";
import type { DeployableIR, EnrichedLoomModel } from "../ir/types/loom-ir.js";
import type { MigrationsIR } from "../ir/types/migrations-ir.js";
import { factsFor } from "../platform/metadata.js";
import { MigrationMoveCycleError } from "./migration-chain.js";

type EnrichedDeclaredSystemIR = EnrichedLoomModel["systems"][number];

/** The chains among `all` a deployable hosts — its deployable chain and its
 *  contexts' chains — which it applies to its own database at boot.  Frontend
 *  platforms (no DB) host none. */
export function migrationsForDeployable(
  d: DeployableIR,
  all: readonly MigrationsIR[],
  sys: EnrichedDeclaredSystemIR,
): MigrationsIR[] {
  const live = migrationChains(sys);
  const hosted = new Set(
    live.filter((c) => c.host === d.name).map((c) => chainKey(c.kind, c.name)),
  );
  const liveKeys = new Set(live.map((c) => chainKey(c.kind, c.name)));
  return all.filter((m) => {
    const key = chainKey(m.chain, m.module);
    // A removed context's chain has no unit; it carries its rendering host.
    return hosted.has(key) || (!liveKeys.has(key) && m.host === d.name);
  });
}

/** Refuses generations a deployable has no order to apply on a fresh database
 *  (`loom.migration-move-cycle`).  A live backend applies its chains in passes
 *  (`chainPasses`); a frozen one applies each chain whole (`chainHistories`).
 *  Recording asks this too, so `migrate add` never writes a chain `generate
 *  system` refuses. */
export function refuseUnorderedChains(
  sys: EnrichedDeclaredSystemIR,
  migrations: readonly MigrationsIR[],
): void {
  for (const d of sys.deployables) {
    const own = migrationsForDeployable(d, migrations, sys);
    try {
      if (factsFor(d.platform)?.frozen === false) chainPasses(sys, own);
      else chainHistories(sys, own);
    } catch (err) {
      if (err instanceof ChainOrderCycle) throw new MigrationMoveCycleError(err.first, err.second);
      throw err;
    }
  }
}
