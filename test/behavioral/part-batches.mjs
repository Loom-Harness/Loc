// What a save of an aggregate with many parts sends, counted on a real Postgres with each
// node persistence adapter: the number of statements does not follow the number of parts.
//
//   added     one part added to a thousand writes the parts in a few statements
//   removed   six hundred parts dropped at once leave in one
//
//   DATABASE_URL=… [PARTS=5000] node part-batches.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.  Every part is still written, changed or
// not; the check is on how many statements carry them.

import { pathToFileURL } from "node:url";
import { booted, idOf, query } from "./keyed-isolation.mjs";

const PARTS = Number(process.env.PARTS ?? 1000);
const DROPPED = 600;

const MODEL = `
system Boxes {
  subdomain S {
    context Store has handlers {
      aggregate Box has crud {
        name: string
        contains things: Thing[]
        entity Thing { sku: string }
        operation put(sku: string) { things += Thing { sku: sku } }
        operation drop(kind: string) { things := things.where(t => not t.sku.startsWith(kind)) }
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: Store, kind: state, use: pg }
  deployable d { platform: __PLATFORM__ contexts: [Store] dataSources: [st] serves: A port: 4000 }
}
language Domain { term Box { plural: Boxes } }
`;

const checkParts = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, MODEL, { dir: "d", name: "part_batches" }, async ({ url, post, check, log }) => {
    const box = idOf(await post("/boxes", { name: "b" }));
    await query(url, `insert into store.thing (id, box_id, sku)
        select gen_random_uuid(), '${box}', case when i <= ${DROPPED} then 'x' else 'y' end || i from generate_series(1, ${PARTS}) i;
      create table store.sent(op text);
      create function store.sent() returns trigger language plpgsql as $f$ begin
        insert into store.sent values (tg_op); return null; end $f$;
      create trigger sent after insert or delete on store.thing for each statement execute function store.sent()`);
    const count = async () => (await query(url, `select count(*)::int as n from store.thing`))[0].n;
    const act = async (path, body) => {
      await query(url, "truncate store.sent");
      const from = performance.now();
      const { status } = await post(`/boxes/${box}/${path}`, body);
      const ms = Math.round(performance.now() - from);
      const [{ n }] = await query(url, "select count(*)::int as n from store.sent");
      return { status, statements: n, ms, parts: await count() };
    };
    // Both adapters send at least 300 rows at a time.
    const most = Math.ceil((PARTS + 1) / 300);
    const added = await act("put", { sku: "new" });
    check(`added: ${added.parts} parts are saved in ${added.statements} statements (${added.ms} ms)`, added.status < 300 && added.parts === PARTS + 1 && added.statements <= most, { added, log: log() });
    const removed = await act("drop", { kind: "x" });
    check(`removed: ${DROPPED} parts leave in one statement (${removed.ms} ms)`, removed.status < 300 && removed.parts === PARTS + 1 - DROPPED && removed.statements <= 1 + most, { removed, log: log() });
  });

/** Print the checks for both adapters; returns how many failed. */
export async function reportPartBatches(databaseUrl) {
  process.stdout.write("\n▶ part-batches  [drizzle and mikroorm]\n");
  let failed = 0;
  for (const persistence of ["drizzle", "mikroorm"])
    for (const c of await checkParts(databaseUrl, persistence)) {
      if (!c.ok) failed++;
      process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
    }
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportPartBatches(url)) === 0 ? 0 : 1);
}
