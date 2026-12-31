// Types for `repository-work.mjs`, which the fast suite runs too
// (`test/system/repository-work.test.ts`).

/** Writes the lines that open an app's database, for the app generated in `dir`. */
export type StoreSource = (dir: string, context: string) => string;

export const pgliteStore: (migrations: readonly string[]) => StoreSource;

/** The text of `repository-work.ddd` as `adapter` runs it. */
export const modelFor: (adapter: "drizzle" | "mikroorm", text: string) => string;

/** A module whose `run()` answers the checks. */
export const entrySource: (
  dir: string,
  adapter: "drizzle" | "mikroorm",
  store?: StoreSource,
) => string;
