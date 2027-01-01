// A server on Postgres, on both node persistence adapters:
//
//   starts    with one pooled connection: the boot lock holds none of the pool's,
//             so the start-up has it
//   released  the lock's connection is gone once the app listens, or a second
//             replica would wait for good                  → `underBootLock`
//   seeds     beside a role that owns nothing, `npm run db:seed` runs its DDL as
//             the migrator                                     → `asMigrator`
//
//   DATABASE_URL=… node one-connection.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { booted, query } from "./keyed-isolation.mjs";
import { reportChecks } from "./mikro-app.mjs";

const SOURCE = `
system One {
  subdomain Shop {
    context Sales has handlers {
      aggregate Item is optimisticallyConcurrent, has crud { name: string }
      seed default { Item { name: "first" } }
      seed demo { Item { name: "second" } }
    }
  }
  api OneApi has routes(of: Shop)
  storage primary { type: postgres }
  resource salesState { for: Sales, kind: state, use: primary }
  deployable d { platform: __PLATFORM__  contexts: [Sales]  resources: [salesState]  serves: OneApi  port: 4000 }
}
language Domain { term Item { plural: Items } }
`;

const execute = promisify(execFile);

const names = async (url) => (await query(url, "select name from sales.items order by name")).map((r) => r.name).join();

/** With no migrator named, the migrations and seeds of the start-up ask the pool. */
const starts = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, SOURCE, { dir: "d", name: "one_connection", pool: 1 }, async ({ url, post, check, log }) => {
    const made = await post("/items", { name: "made" });
    check("starts: an app with one pooled connection starts and serves", made.status === 201 && (await names(url)) === "first,made", { made, names: await names(url), log: log() });
    const [held] = await query(url, "select count(*)::int as n from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())");
    check("released: no boot lock is held once it serves", held.n === 0, held);
  });

const seeds = (databaseUrl, persistence) => {
  let dir;
  const write = (deployable) => {
    dir = deployable;
  };
  return booted(databaseUrl, persistence, SOURCE, { dir: "d", name: "seed_role", ownRole: true, write }, async ({ url, env, check }) => {
    const seeded = await execute("npm", ["run", "db:seed"], { cwd: dir, env: { ...env, SEED_DATA: "demo" }, timeout: 60_000 }).then(
      () => "seeded",
      (e) => `${e.stdout}${e.stderr}`.slice(-1500),
    );
    check("seeds: db:seed works beside a runtime role that may not create a table", seeded === "seeded" && (await names(url)) === "first,second", { seeded, names: await names(url) });
  });
};

/** The checks on both adapters, over the Postgres at `databaseUrl`. */
export const runOneConnectionChecks = async (databaseUrl) =>
  (
    await Promise.all(["drizzle", "mikroorm"].flatMap((p) => [starts(databaseUrl, p), seeds(databaseUrl, p)]))
  ).flat();

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit(reportChecks(await runOneConnectionChecks(url)) ? 0 : 1);
}
