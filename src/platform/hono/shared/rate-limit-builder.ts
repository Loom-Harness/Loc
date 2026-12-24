// `platform/rate-limit.store.ts`: the `rateLimited` counter
// (`src/ir/plan/rate-limit.ts`).  One upsert counts the call and answers the
// window's count, so calls that race on one row are counted one after another
// and never admit more than the limit.  A call over it throws
// `RateLimitedError`, which the error ladder answers 429 with `Retry-After`.
//
// The counters are platform rows: no tenant owns one, and the key a limit
// counts by is an expression of the model.
//
// `platform/rate-limit.ts` holds the one function that counts.  A call is counted in
// routes and workflow bodies, which may not make a system caller
// (`restricted-imports.ts`), and are not handed one: it would open every other
// platform store too.

import { ref } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { tsInstantWire } from "../../../generator/typescript/codec-spelling.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { ownHandle } from "../../../generator/typescript/own-handle.js";
import { TT } from "../../../generator/typescript/ts-symbols.js";
import type { SystemTables } from "../../../ir/plan/system-tables.js";

export function renderRateLimitStore(
  persistence: "drizzle" | "mikroorm",
  tables: SystemTables,
  /** The database that holds the counters, on a deployable with several: a
   *  handler of a context on another one is counted here all the same. */
  database?: string,
): string {
  const t = tables.ref("rateLimit");
  const mikro = persistence === "mikroorm";
  const storeType = (name: string): string => refType(tsNamed(NODE_MODULES.store, name));
  const count = mikro
    ? `(await conn.getConnection().execute(${JSON.stringify(`insert into ${t} (bucket, key, window_start, count) values (?, ?, ?, 1) on conflict (bucket, key, window_start) do update set count = ${t}.count + 1 returning count`)}, [bucket, key, start])) as { count: number }[]`
    : `(await conn.execute(sql\`insert into ${t} (bucket, key, window_start, count) values (\${bucket}, \${key}, \${start}, 1) on conflict (bucket, key, window_start) do update set count = ${t}.count + 1 returning count\`)).rows as { count: number }[]`;
  const prune = mikro
    ? `await conn.getConnection().execute(${JSON.stringify(`delete from ${t} where bucket = ? and window_start < ?`)}, [bucket, start])`
    : `await conn.execute(sql\`delete from ${t} where bucket = \${bucket} and window_start < \${start}\`)`;
  return [
    `// Auto-generated.  Do not edit by hand.`,
    ...(mikro ? [] : [`import { sql } from "drizzle-orm";`]),
    ``,
    `/** A caller over a \`rateLimited\` limit: 429, retry after \`retryAfter\` seconds. */`,
    `export class RateLimitedError extends Error {`,
    `  readonly retryAfter: number;`,
    `  constructor(retryAfter: number) {`,
    `    super("Too many requests");`,
    `    this.name = "RateLimitedError";`,
    `    this.retryAfter = retryAfter;`,
    `  }`,
    `}`,
    ``,
    `export function openRateLimits(db: ${storeType("Db")}, _within: ${storeType("SystemScope")}) {`,
    `  const conn = ${ownHandle(database, `${ref(tsNamed(NODE_MODULES.store, "sqlOf"))}<${mikro ? TT.EntityManager : TT.NodePgDatabase}>(db)`)};`,
    `  return {`,
    `    /** Count one call of \`bucket\` for \`key\` in the current window of`,
    `     *  \`windowMs\`, and refuse it past \`max\`. */`,
    `    async take(bucket: string, key: string, max: number, windowMs: number): Promise<void> {`,
    `      const now = Date.now();`,
    `      const opened = now - (now % windowMs);`,
    `      const start = ${tsInstantWire("new Date(opened)")};`,
    `      const [row] = ${count};`,
    `      const calls = row?.count ?? 1;`,
    `      // The first call of a window drops the bucket's closed ones.`,
    `      if (calls === 1) ${prune};`,
    `      if (calls > max) throw new RateLimitedError(Math.ceil((opened + windowMs - now) / 1000));`,
    `    },`,
    `  };`,
    `}`,
    ``,
  ].join("\n");
}

export function renderCountCall(): string {
  const store = (name: string): string => ref(tsNamed(NODE_MODULES.store, name));
  return [
    `// Auto-generated.  Do not edit by hand.`,
    ``,
    `/** Count one call of \`bucket\` for \`key\`; past \`max\` in \`windowMs\` it throws`,
    ` *  \`RateLimitedError\`. */`,
    `export function countCall(`,
    `  db: ${refType(tsNamed(NODE_MODULES.store, "Db"))},`,
    `  bucket: string,`,
    `  key: string,`,
    `  max: number,`,
    `  windowMs: number,`,
    `): Promise<void> {`,
    `  const counters = ${ref(tsNamed(NODE_MODULES.rateLimitStore, "openRateLimits"))}(db, ${store("systemScope")}("rate limits"));`,
    `  return counters.take(bucket, key, max, windowMs);`,
    `}`,
    ``,
  ].join("\n");
}
