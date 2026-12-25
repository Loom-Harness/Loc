// -------------------------------------------------------------------------
// MikroORM CLI config, outbox-drain / save-transaction line builders, and
// connection setup + package deps.  Split out of mikroorm.ts by packet 2.6
// (wave-2) — mechanical move, no logic change.
// -------------------------------------------------------------------------

import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { barrel, NODE_MODULES, obsModule } from "../layout.js";
import { inRowTenant } from "../row-tenant.js";

// ---------------------------------------------------------------------------
// mikro-orm.config.ts — the standard MikroORM config module.
// ---------------------------------------------------------------------------

/** `searchPath`: the schemas the migration chain puts this deployable's tables
 *  in (`searchPathSchemas`).  The entities name their tables unqualified, so
 *  every pooled connection starts with that `search_path`. */
export function renderMikroConfig(
  searchPath: readonly string[] = ["public"],
  /** The deployable keeps state in several databases: the config of each
   *  further database's connection is `mikroConfigFor(<its url>)`. */
  severalDatabases = false,
  /** Two entities map one table: a built-in aggregate's Row reads the outbox
   *  table beside the runtime's own Row of it. */
  sharesTable = false,
): string {
  const path = searchPath.map((s) => `"${s}"`).join(",");
  const options = [
    "  entities,",
    ...(sharesTable
      ? ["  // The dead letters are rows of the outbox table, so two entities map it."]
      : []),
    // MikroORM refuses to start on an empty list, and a deployable may keep no
    // table: one whose handlers only call resources.
    "  // A server that keeps no table maps no entity.",
    `  discovery: { warnWhenNoEntities: false${sharesTable ? ", checkDuplicateTableNames: false" : ""} },`,
    "  // No RequestContext middleware in the generated server, so repositories",
    "  // fork the EntityManager per call instead of relying on the global EM.",
    "  allowGlobalContext: true,",
    "  // The migrations create each context's tables in its own schema.",
    `  driverOptions: { options: ${JSON.stringify(`-c search_path=${path}`)}, onPoolCreated: watchDatabase },`,
  ];
  return (
    lines(
      "// Auto-generated.  MikroORM configuration (persistence: mikroorm).",
      `import { defineConfig } from "@mikro-orm/postgresql";`,
      `import { entities } from "${barrel("entities")}";`,
      `import { watchDatabase } from "${obsModule("database")}";`,
      "",
      "if (!process.env.DATABASE_URL) {",
      "  throw new Error(",
      '    "DATABASE_URL is required.  Set it in the environment " +',
      '      "(e.g. postgres://user:pass@host:5432/db).",',
      "  );",
      "}",
      "",
      ...(severalDatabases
        ? [
            "/** The configuration of the connection to `url`: every database of the",
            " *  deployable maps every entity, and each context's code runs on its own.",
            " *  Each further database names its own `contextName`, so a transaction open",
            " *  on one database never becomes the context of another's EntityManager. */",
            'export function mikroConfigFor(url: string, contextName = "default") {',
            "  return defineConfig({",
            "    clientUrl: url,",
            "    contextName,",
            ...options.map((l) => `  ${l}`),
            "  });",
            "}",
            "",
            "export default mikroConfigFor(process.env.DATABASE_URL);",
          ]
        : [
            "export default defineConfig({",
            "  clientUrl: process.env.DATABASE_URL,",
            ...options,
            "});",
          ]),
    ) + "\n"
  );
}

/** The body of a repository `save`: its write statements in one real database
 *  transaction, which also stores the durable events.
 *
 *  The generated server has no `RequestContext` middleware (see `mikroConfig`'s
 *  `allowGlobalContext` comment), so on an ordinary route a bare
 *  `fork({ keepTransactionContext: true })` joins nothing and each statement
 *  would commit alone.  `em.transactional` defaults to
 *  `TransactionPropagation.NESTED`, so inside a route's own transaction it
 *  opens a savepoint, and the callback's EntityManager (`em`) is the handle
 *  every write goes through.  The read behind the version guard is inside too:
 *  a read-then-write guard outside the transaction is a race.
 *
 *  The pending events are drained first and the durable ones recorded by the
 *  transaction's last statement, so an outbox row commits or rolls back with
 *  the aggregate's rows; the rest are dispatched after the commit
 *  (`mikroSaveDispatchLines`).  A dispatcher with no durable channel has no
 *  `recordDurable`, and then every event is.
 *
 *  Every storage shape saves through here: a save that dispatched
 *  `pullEvents()` itself would lose a durable event to a crash after its
 *  commit. */
export function mikroSaveTxLines(
  agg: Pick<AggregateIR, "capabilities" | "persistedAs">,
  writeLines: readonly (string | null)[],
): (string | null)[] {
  const record = `    dispatchAfterCommit = (await ${inRowTenant(agg, "this.events.recordDurable?.(pendingEvents, em)")}) ?? pendingEvents;`;
  return [
    `    const pendingEvents = aggregate.pullEvents();`,
    `    let dispatchAfterCommit = pendingEvents;`,
    `    await this.em.fork({ keepTransactionContext: true }).transactional(async (em) => {`,
    ...[...writeLines, record].map((l) => (l === null || l === "" ? l : `  ${l}`)),
    `    });`,
  ];
}

/** The loop that dispatches what a committed save (`mikroSaveTxLines`) still
 *  owes. */
export function mikroSaveDispatchLines(
  agg: Pick<AggregateIR, "name" | "capabilities" | "persistedAs">,
): string[] {
  return [
    `    for (const event of dispatchAfterCommit) {`,
    `      requestLog().info({ event: "event_dispatched", event_type: (event as { type: string }).type, aggregate: "${agg.name}", id: aggregate.id as string });`,
    `      await ${inRowTenant(agg, "this.events.dispatch(event)")};`,
    `    }`,
  ];
}

/** index.ts connection lines: MikroORM over the schema the shared migration
 *  chain creates (applied by `db/migrate.ts` right after), exposing the
 *  EntityManager as `db`. */
export function mikroConnectionSetup(): readonly string[] {
  return [`const orm = await MikroORM.init(mikroConfig);`, `const db = orm.em;`];
}

/** Drizzle import lines in index.ts to swap out, and the MikroORM ones to swap
 *  in, when the deployable selects mikroorm. */

export const MIKRO_INDEX_IMPORTS: readonly string[] = [
  `import { MikroORM } from "@mikro-orm/postgresql";`,
  `import mikroConfig from "${NODE_MODULES.mikroConfig}";`,
];

/** package.json dependency rows (JSON-shaped, like the drizzle adapter). */

export const MIKRO_ORM_VERSION = "7.2.5";

export const MIKRO_DEPS: readonly string[] = [
  `"@mikro-orm/core": "${MIKRO_ORM_VERSION}",`,
  `"@mikro-orm/postgresql": "${MIKRO_ORM_VERSION}",`,
];
