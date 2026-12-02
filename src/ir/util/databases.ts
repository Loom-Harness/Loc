// ---------------------------------------------------------------------------
// Database topology — which Postgres database each backend deployable runs on.
//
// Every `needsDb` deployable owns one database, named after itself.  A
// `storage` names the Postgres server the database lives on, not the
// database: two deployables bound to one storage share a server and keep
// separate databases.  Each deployable migrates its own database at boot —
// its deployable chain and the chain of every context it hosts
// (`src/ir/plan/migration-chains.ts`) — so no two migration runners ever
// share a migration-history table.
//
// The compose file (`DATABASE_URL`, `db-init/`) and the playground's storage
// plan read this module, so they cannot disagree about which database a
// deployable uses.
// ---------------------------------------------------------------------------

import { descriptorFor } from "../../platform/metadata.js";
import { serviceSlug } from "../../util/service-slug.js";
import type { DeployableIR } from "../types/deployment.js";
import type { SystemIR } from "../types/system.js";

type Topology = Pick<SystemIR, "deployables">;

/** A deployable's database. */
export interface DatabaseBinding {
  /** The Postgres database name (`CREATE DATABASE <name>`). */
  readonly name: string;
}

/** The database a `needsDb` deployable runs on; undefined for a deployable
 *  whose platform has no database. */
export function databaseOf(_sys: Topology, d: DeployableIR): DatabaseBinding | undefined {
  if (!d.platform || !descriptorFor(d.platform).needsDb) return undefined;
  return { name: serviceSlug(d.name) };
}

/** Every database the system provisions, in declaration order. */
export function systemDatabases(sys: Topology): string[] {
  const out: string[] = [];
  for (const d of sys.deployables) {
    const db = databaseOf(sys, d);
    if (db && !out.includes(db.name)) out.push(db.name);
  }
  return out;
}
