// -------------------------------------------------------------------------
// MikroORM CLI config, outbox-drain / save-transaction line builders, and
// connection setup + package deps.  Split out of mikroorm.ts by packet 2.6
// (wave-2) — mechanical move, no logic change.
// -------------------------------------------------------------------------

import { lines } from "../../../util/code-builder.js";
import { barrel, NODE_MODULES, obsModule } from "../layout.js";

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
