// `platform/databases.ts` — the connection of each database a deployable keeps
// state in, and the database each context's code runs on.
//
// Emitted only for a deployable with more than one database (`databasesOf`,
// `src/ir/util/databases.ts`); a deployable with one database passes its one
// handle everywhere and has no such module.
//
// A transaction never spans two databases.  Every entry into a context's code
// (its command and query dispatch, its repositories, its reactors and folds)
// takes the handle it was given through `onDatabase(<its database>, handle)`:
//
//   - a connection registered for another database, or a transaction the relay
//     opened on another database's outbox, is swapped for the context's own
//     connection;
//   - any other handle — the context's own connection, or a transaction its
//     own code opened on it — is kept, so the context's writes stay in the
//     transaction that holds them.

import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import type { DeployableIR, SystemIR } from "../../../ir/types/loom-ir.js";
import type { DatabaseBinding } from "../../../ir/util/databases.js";
import { contextDatabase, databaseEnvs, databasesOf } from "../../../ir/util/databases.js";
import { lines } from "../../../util/code-builder.js";

/** The text of `platform/databases.ts` for `databases` (first one first). */
export function renderDatabasesModule(
  databases: readonly DatabaseBinding[],
  usingMikro = false,
): string {
  const rows = databases.map((db) => {
    const env = databaseEnvs(db);
    return `  { name: ${JSON.stringify(db.name)}, url: ${JSON.stringify(env.url)}, migratorUrl: ${JSON.stringify(env.migratorUrl)} },`;
  });
  return lines(
    "// Auto-generated.",
    "// The databases this deployable keeps state in.  A transaction never spans",
    "// two of them: a context's code runs on its own database (`onDatabase`), and",
    "// a transaction opened there stays on it.",
    ...(usingMikro
      ? [
          `import type { EntityManager } from "@mikro-orm/postgresql";`,
          "",
          "type Db = EntityManager;",
        ]
      : [
          `import type { NodePgDatabase } from "drizzle-orm/node-postgres";`,
          `import type * as schema from "${NODE_MODULES.hostSchema}";`,
          "",
          "type Db = NodePgDatabase<typeof schema>;",
        ]),
    "",
    "/** Every database, the first one first, with the variables naming its",
    " *  runtime and migrator connections. */",
    "export const DATABASES = [",
    ...rows,
    "] as const;",
    "",
    'export type DatabaseName = (typeof DATABASES)[number]["name"];',
    "",
    "const handles = new Map<string, Db>();",
    "/** The database each registered connection, and each transaction the relay",
    " *  opened, belongs to. */",
    "const owners = new WeakMap<object, string>();",
    "",
    "/** Registers the connection of database `name`; boot registers each one. */",
    "export function registerDatabase(name: DatabaseName, db: Db): void {",
    "  handles.set(name, db);",
    "  owners.set(db, name);",
    "}",
    "",
    "/** The registered connection of database `name`. */",
    "export function databaseHandle(name: DatabaseName): Db {",
    "  const db = handles.get(name);",
    "  if (!db) throw new Error(`database '${name}' is not connected`);",
    "  return db;",
    "}",
    "",
    "/** Marks `handle`, a transaction opened on database `name` outside any",
    " *  context's code, as that database's. */",
    "export function ownedBy<T extends object>(name: DatabaseName, handle: T): T {",
    "  owners.set(handle, name);",
    "  return handle;",
    "}",
    "",
    "/** What a body has open, by database: a read beside it runs there.  A second",
    " *  connection would wait for the pool while the body holds the first. */",
    "export class OpenHandles {",
    "  readonly of: ReadonlyMap<string, unknown>;",
    "  constructor(of: Iterable<readonly [string, unknown]>) {",
    "    this.of = new Map<string, unknown>(of);",
    "  }",
    "}",
    "",
    "/** The handle a read of database `name` runs on beside a body that holds",
    " *  `handle`: `handle` when it is known to be that database's, else that",
    " *  database's connection.  A transaction a context's own code opened is not",
    " *  known to be any database's. */",
    "export function readingOn(name: DatabaseName, handle: unknown): Db {",
    "  if (handle instanceof OpenHandles) return (handle.of.get(name) as Db | undefined) ?? databaseHandle(name);",
    '  const known = typeof handle === "object" && handle !== null && owners.get(handle) === name;',
    "  return known ? (handle as Db) : databaseHandle(name);",
    "}",
    "",
    "/** The handle code of database `name` runs on: `current` when it is that",
    " *  database's, or a transaction code of that database opened, else that",
    " *  database's connection. */",
    "export function onDatabase<T extends object>(name: DatabaseName, current: T): T {",
    "  const owner = owners.get(current);",
    "  return owner === undefined || owner === name ? current : (databaseHandle(name) as unknown as T);",
    "}",
    "",
  );
}

/** The database context `name`'s code runs on, on a deployable keeping state in
 *  several; undefined on one with a single database. */
export function databaseOfContext(
  sys: SystemIR,
  deployable: DeployableIR,
  name: string,
): string | undefined {
  return databasesOf(sys, deployable).length > 1
    ? contextDatabase(sys, deployable, name)?.name
    : undefined;
}
