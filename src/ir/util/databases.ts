// ---------------------------------------------------------------------------
// Database topology — which Postgres databases each backend deployable runs
// on, and which of them holds each context.
//
// A `storage` names the Postgres server a database lives on, not the
// database: two deployables bound to one storage share a server and keep
// separate databases.  A `needsDb` deployable has one database per distinct
// Postgres storage among its `state`, `snapshot` and `eventLog` bindings, in
// `dataSources:` order, and always at least one:
//
//   - the first is named after the deployable (`orders_svc`), and is the one
//     a deployable with a single database has always had;
//   - each later one is named after the deployable and its storage
//     (`orders_svc_ledger`).
//
// A context lives in exactly one of them: the database of the `kind: state`
// resource whose `for:` names it, else the deployable's first database.  A
// transaction never spans two databases.  The deployable's own runtime tables
// (outbox, inbox, timers, migration ledger) exist in every database.
//
// Each deployable migrates its own databases at boot — its deployable chain in
// every database and each context's chain in that context's database
// (`src/ir/plan/migration-chains.ts`) — so no two migration runners ever share
// a migration-history table.
//
// The compose file (`DATABASE_URL`, `db-init/`) and the playground's storage
// plan read this module, so they cannot disagree about which database a
// deployable or a context uses.
// ---------------------------------------------------------------------------

import { descriptorFor } from "../../platform/metadata.js";
import { snake } from "../../util/naming.js";
import { databaseUrlEnvs } from "../../util/runtime-wire-names.js";
import { serviceSlug } from "../../util/service-slug.js";
import type { DeployableIR } from "../types/deployment.js";
import type { SystemIR } from "../types/system.js";

type Topology = Pick<SystemIR, "deployables">;
type Bindings = Pick<SystemIR, "dataSources" | "storages">;

/** The resource kinds whose rows live in a deployable's database. */
export const DATABASE_RESOURCE_KINDS: ReadonlySet<string> = new Set([
  "state",
  "snapshot",
  "eventLog",
]);

/** One database of a deployable. */
export interface DatabaseBinding {
  /** The Postgres database name (`CREATE DATABASE <name>`). */
  readonly name: string;
  /** The `storage` it lives on; absent for a deployable that binds no
   *  Postgres storage. */
  readonly storage?: string;
  /** True for the deployable's first database. */
  readonly primary: boolean;
}

/** The deployable's first database; undefined for a deployable whose platform
 *  has no database. */
export function databaseOf(_sys: Topology, d: DeployableIR): DatabaseBinding | undefined {
  if (!d.platform || !descriptorFor(d.platform).needsDb) return undefined;
  return { name: serviceSlug(d.name), primary: true };
}

/** The Postgres storages the deployable's database bindings use, in
 *  `dataSources:` order. */
function databaseStorages(sys: Partial<Bindings>, d: DeployableIR): string[] {
  const typeOf = new Map((sys.storages ?? []).map((s) => [s.name, s.type]));
  const out: string[] = [];
  for (const dsName of d.dataSourceNames ?? []) {
    const ds = (sys.dataSources ?? []).find((x) => x.name === dsName);
    if (!ds || !DATABASE_RESOURCE_KINDS.has(ds.kind)) continue;
    if (typeOf.get(ds.storageName) !== "postgres") continue;
    if (!out.includes(ds.storageName)) out.push(ds.storageName);
  }
  return out;
}

/** Every database of a `needsDb` deployable, its first database first; empty
 *  for a deployable whose platform has no database. */
export function databasesOf(sys: Partial<Bindings> & Topology, d: DeployableIR): DatabaseBinding[] {
  const first = databaseOf(sys, d);
  if (!first) return [];
  const storages = databaseStorages(sys, d);
  if (storages.length === 0) return [first];
  return storages.map((storage, i) =>
    i === 0
      ? { ...first, storage }
      : { name: `${first.name}_${serviceSlug(storage)}`, storage, primary: false },
  );
}

/** The database of `d` that holds context `ctx`: the one its `kind: state`
 *  binding's storage names, else the deployable's first database. */
export function contextDatabase(
  sys: Partial<Bindings> & Topology,
  d: DeployableIR,
  ctx: string,
): DatabaseBinding | undefined {
  const all = databasesOf(sys, d);
  const state = (sys.dataSources ?? []).find(
    (x) =>
      x.contextName === ctx && x.kind === "state" && (d.dataSourceNames ?? []).includes(x.name),
  );
  return all.find((db) => state !== undefined && db.storage === state.storageName) ?? all[0];
}

/** The environment variables naming a database's connections: the first
 *  database's are `DATABASE_URL` and `MIGRATOR_DATABASE_URL`, each further
 *  one's carry its storage's name. */
export function databaseEnvs(db: DatabaseBinding): ReturnType<typeof databaseUrlEnvs> {
  return databaseUrlEnvs(
    db.primary || db.storage === undefined ? undefined : snake(db.storage).toUpperCase(),
  );
}

/** Every database the system provisions, in declaration order. */
export function systemDatabases(sys: Partial<Bindings> & Topology): string[] {
  const out: string[] = [];
  for (const d of sys.deployables)
    for (const db of databasesOf(sys, d)) if (!out.includes(db.name)) out.push(db.name);
  return out;
}
