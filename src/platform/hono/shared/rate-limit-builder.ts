// `host/rate-limit.ts`: the `rateLimited` counter (`src/ir/plan/rate-limit.ts`).
// One upsert counts the call and reads the window's count; a call over the
// limit throws `RateLimitedError`, which the error ladder answers 429 with
// `Retry-After`.  Older windows of the same (bucket, key) are dropped.

import type { SystemTables } from "../../../ir/plan/system-tables.js";

export function renderRateLimitModule(
  persistence: "drizzle" | "mikroorm",
  tables: SystemTables,
): string {
  const t = tables.ref("rateLimit");
  const mikro = persistence === "mikroorm";
  const count = mikro
    ? `(await db.getConnection().execute("insert into ${t} (bucket, key, window_start, count) values (?, ?, ?, 1) on conflict (bucket, key, window_start) do update set count = ${t}.count + 1 returning count", [bucket, key, start], "all", db.getTransactionContext())) as { count: number }[]`
    : `(await db.execute(sql\`insert into ${t} (bucket, key, window_start, count) values (\${bucket}, \${key}, \${start}, 1) on conflict (bucket, key, window_start) do update set count = ${t}.count + 1 returning count\`)).rows as { count: number }[]`;
  const prune = mikro
    ? `await db.getConnection().execute("delete from ${t} where bucket = ? and key = ? and window_start < ?", [bucket, key, start], "run", db.getTransactionContext());`
    : `await db.execute(sql\`delete from ${t} where bucket = \${bucket} and key = \${key} and window_start < \${start}\`);`;
  return [
    `// Auto-generated.  Do not edit by hand.`,
    ...(mikro ? [] : [`import { sql } from "drizzle-orm";`]),
    ``,
    `/** A caller over a \`rateLimited\` limit: 429, retry after \`retryAfter\` seconds. */`,
    `export class RateLimitedError extends Error {`,
    `  readonly retryAfter: number;`,
    `  constructor(retryAfter: number) {`,
    `    super("Too many requests");`,
    `    this.retryAfter = retryAfter;`,
    `    this.name = "RateLimitedError";`,
    `  }`,
    `}`,
    ``,
    `/** Count one call of \`bucket\` for \`key\` in the current fixed window of`,
    ` *  \`windowMs\`, and refuse it past \`max\`. */`,
    `// biome-ignore lint/suspicious/noExplicitAny: the database handle of either persistence`,
    `export async function takeRateLimit(db: any, bucket: string, key: string, max: number, windowMs: number): Promise<void> {`,
    `  const now = Date.now();`,
    `  const windowStart = now - (now % windowMs);`,
    `  const start = new Date(windowStart).toISOString();`,
    `  const [row] = ${count};`,
    `  ${prune}`,
    `  if ((row?.count ?? 1) > max) throw new RateLimitedError(Math.ceil((windowStart + windowMs - now) / 1000));`,
    `}`,
    ``,
  ].join("\n");
}
