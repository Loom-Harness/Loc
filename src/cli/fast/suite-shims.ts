// What the emitted suites import, where they run in one process on PGlite.
//
// A context's integration suite connects to a Postgres of its own and migrates it.
// Here the host keeps the database: it opens one in the process, applies the
// project's migrations, and leaves it at `globalThis.__loomDatabase`.  The suite's
// connection and its migration run resolve to that.  Only an integration suite gets
// these, so the app's own modules keep the imports they were written with.
//
// Read by the fast run and by the behaviour tier (test/behavioral/run.mjs).

/** An emitted context integration suite, by its file name. */
export const isIntegrationSuite = (file: string): boolean => /\.integration\.test\.ts$/.test(file);

const PG = "export class Pool {}";
const DRIZZLE =
  'import { drizzle as open } from "drizzle-orm/pglite";\n' +
  "export const drizzle = (_pool, options) => open(globalThis.__loomDatabase, options);";
const MIGRATED = "export const migrate = async () => {};";

/** The module an integration suite gets for its import of `specifier`, or undefined to
 *  leave the import as it is. */
export function integrationShim(specifier: string): string | undefined {
  if (specifier === "pg") return PG;
  if (specifier === "drizzle-orm/node-postgres") return DRIZZLE;
  // Drizzle's own migrator, or the one the project ships (`platform/migrate`).
  if (specifier === "drizzle-orm/node-postgres/migrator") return MIGRATED;
  return /^\.\.?\/(.*\/)?platform\/migrate(\.js)?$/.test(specifier) ? MIGRATED : undefined;
}
