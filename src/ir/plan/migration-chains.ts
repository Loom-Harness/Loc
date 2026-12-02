// The migration chains a system records — the units the migration builder
// derives a generation for, the snapshot store keys a baseline by, and the
// system orchestrator hands each backend.  One chain per subdomain that a
// backend deployable owns (`migrationsOwner`), named after the subdomain.
//
// Every consumer that asks "which chains exist, and whose tables does each
// derive" reads this fact, so the builder, the drift check and the chain the
// backends render cannot disagree on the set.  `test/system/migration-chains-
// census.test.ts` refuses a re-derivation from `migrationsOwner` in the
// migration pipeline.

import type { EnrichedSubdomainIR, EnrichedSystemIR } from "../types/loom-ir.js";

/** One recorded migration chain. */
export interface MigrationChainUnit {
  /** The chain's name — what `MigrationsIR.module`, a chain entry's `module`
   *  and the snapshot store key carry. */
  readonly name: string;
  /** The contexts whose tables the chain derives, as the subdomain view the
   *  schema derivation reads (`schemaFromModule`). */
  readonly module: EnrichedSubdomainIR;
  /** The backend deployable that owns the chain. */
  readonly owner: string;
}

/** The system's migration chains, in subdomain declaration order. */
export function migrationChains(sys: Pick<EnrichedSystemIR, "subdomains">): MigrationChainUnit[] {
  return sys.subdomains.flatMap((md) =>
    md.migrationsOwner ? [{ name: md.name, module: md, owner: md.migrationsOwner }] : [],
  );
}
