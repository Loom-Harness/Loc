// The system tables of a backend deployable — where the generated runtime keeps
// its own rows (the outbox, the consumer inbox, the timer claim and watermark,
// the migration ledger, the seed marker, workflow runs, idempotency keys, the
// results of sends to another database, the uploads no row was seen to hold).
//
// One answer per deployable, read by the migration builder (which creates the
// tables), the migration chains (where a chain keeps its ledger), the shared
// SQL builders (the relay pick, the run claim, the timer claim, the inbox, the
// test reset) and every emitter that names one of these tables.  Two
// deployables on one database must not share a system table, so a target that
// keeps them in the deployable's own schema (`SYSTEM_TABLE_PLACEMENT` in
// `src/util/system-table-placement.ts`) names them there: `"<deployable>".__outbox`,
// with the ledger `"<deployable>".__migrations` and each context chain's ledger
// `"<context schema>".__migrations`.  A frozen target keeps the unqualified
// `RUNTIME_TABLES` spellings and its framework's own ledger.
//
// `test/system/runtime-table-name-census.test.ts` refuses a system table name
// spelled anywhere else in `src/`, and a read of `RUNTIME_TABLES` outside this
// module and the frozen emitters.

import { snake } from "../../util/naming.js";
import { RUNTIME_TABLES } from "../../util/runtime-tables.js";
import { SYSTEM_TABLE_PLACEMENT } from "../../util/system-table-placement.js";
import type { DeployableIR } from "../types/loom-ir.js";

/** The system tables, by role. */
export type SystemTableRole =
  | "outbox"
  | "inbox"
  | "timer"
  | "timerRuns"
  | "migrations"
  | "seed"
  | "idempotencyKey"
  | "sendResult"
  | "rateLimit"
  | "upload";

/** The indexes the migration builder creates over the system tables. */
export type SystemIndexRole = "outboxPending" | "outboxKey";

/** Where one deployable keeps its system tables. */
export interface SystemTables {
  /** The Postgres schema the system tables and the deployable chain's ledger
   *  live in; `undefined` is the unqualified `public` schema. */
  readonly schema: string | undefined;
  /** Each table's bare name. */
  readonly name: Readonly<Record<SystemTableRole, string>>;
  /** Each index's bare name (an index lives in its table's schema). */
  readonly index: Readonly<Record<SystemIndexRole, string>>;
  /** The schema the deployable chain keeps its migration history in. */
  readonly historySchema: string;
  /** The table as SQL names it: `"<schema>".<name>`, or the bare name. */
  ref(role: SystemTableRole): string;
  /** The quoted schema as SQL names it (`"<schema>"`); `undefined` in `public`. */
  schemaRef(): string | undefined;
}

/** The schema of an unqualified table. */
const PUBLIC_SCHEMA = "public";

function systemTables(
  schema: string | undefined,
  name: Readonly<Record<SystemTableRole, string>>,
): SystemTables {
  const quoted = schema === undefined ? undefined : `"${schema.replace(/"/g, '""')}"`;
  return {
    schema,
    name,
    index: {
      outboxPending: `${name.outbox}_pending_idx`,
      outboxKey: `${name.outbox}_key_idx`,
    },
    historySchema: schema ?? PUBLIC_SCHEMA,
    ref: (role) => (quoted === undefined ? name[role] : `${quoted}.${name[role]}`),
    schemaRef: () => quoted,
  };
}

/** The frozen targets' system tables: unqualified, in `public`, under the
 *  `RUNTIME_TABLES` spellings.  The ledger is the one the python and Dapper
 *  runners keep; the other frozen runners keep their framework's own. */
export const FROZEN_SYSTEM_TABLES: SystemTables = systemTables(undefined, {
  outbox: RUNTIME_TABLES.outbox,
  inbox: RUNTIME_TABLES.inbox,
  timer: RUNTIME_TABLES.timer,
  timerRuns: RUNTIME_TABLES.timerRuns,
  migrations: RUNTIME_TABLES.migrations,
  seed: RUNTIME_TABLES.seed,
  idempotencyKey: RUNTIME_TABLES.idempotencyKey,
  sendResult: RUNTIME_TABLES.sendResult,
  rateLimit: RUNTIME_TABLES.rateLimit,
  upload: RUNTIME_TABLES.upload,
});

/** The system tables of `deployable`.  Without a deployable (a schema-only
 *  caller, or generations built by hand) the answer is the frozen one. */
export function systemTablesOf(
  deployable: Pick<DeployableIR, "name" | "platform"> | undefined,
): SystemTables {
  if (deployable === undefined) return FROZEN_SYSTEM_TABLES;
  const placement = SYSTEM_TABLE_PLACEMENT[deployable.platform];
  if (placement === "deployableSchema") {
    return systemTables(snake(deployable.name), {
      outbox: "__outbox",
      inbox: "__inbox",
      timer: "__timer",
      timerRuns: "__timer_runs",
      migrations: "__migrations",
      seed: "__seed",
      idempotencyKey: "__idempotency_key",
      sendResult: "__send_result",
      rateLimit: "__rate_limit",
      upload: "__upload",
    });
  }
  return FROZEN_SYSTEM_TABLES;
}

/** The system tables of the backend deployable named `host` in `sys`. */
export function systemTablesOfHost(
  sys: { readonly deployables: readonly Pick<DeployableIR, "name" | "platform">[] },
  host: string | undefined,
): SystemTables {
  return systemTablesOf(sys.deployables.find((d) => d.name === host));
}
