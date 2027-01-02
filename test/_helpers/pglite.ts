// An in-process Postgres for a test that runs emitted SQL, out of the packages
// `ddd test` installs.

import { createRequire } from "node:module";
import { join } from "node:path";
import { dependencySet, ensureModules, fastCacheDir } from "../../src/cli/fast/modules.js";

export interface Pglite {
  query(sql: string): Promise<{ rows: unknown[] }>;
  exec(sql: string): Promise<unknown>;
  close(): Promise<void>;
}

export async function pglite(): Promise<Pglite> {
  const deps = { "@electric-sql/pglite": dependencySet(new Map(), [])["@electric-sql/pglite"]! };
  const modules = await ensureModules(deps, fastCacheDir(), () => undefined);
  const { PGlite } = createRequire(join(modules, "package.json"))("@electric-sql/pglite");
  return new PGlite();
}
