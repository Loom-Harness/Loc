// Two requests at once that change the same rows, booted on a real Postgres with each
// node persistence adapter (one connection, as PGlite has, never deadlocks):
//
//   swapped   two handlers that name the same two rows in opposite order write them
//             in one order, so the second waits for the first and then finds that its
//             rows are stale                               → `src/ir/plan/save-order.ts`
//   unique    rows of an aggregate with a `unique` key are written in the body's
//             order, whichever id is lower
//   deadlock  one transaction over two commands has no such order: one request is
//             refused with 409 `problem.concurrent-write`, nothing of it is stored, and
//             it runs when it is sent again                → `src/ir/plan/refused-commit.ts`
//   refused   a `serializable` handler that loses answers the same
//   effects   one that may have changed a stored file before that says so
//
//   DATABASE_URL=… node save-order.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { booted, idOf, query } from "./keyed-isolation.mjs";

const MODEL = join(dirname(fileURLToPath(import.meta.url)), "save-order.ddd");

const checkSaves = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, readFileSync(MODEL, "utf8"), { dir: "d", name: "save_order" }, async ({ url, post, check, log }) => {
    const wallet = async (name) => idOf(await post("/wallets", { name, bal: 0 }));
    const a = await wallet("a");
    const b = await wallet("b");
    const balances = async () => (await query(url, "select bal from ledger.wallets order by name")).map((r) => r.bal);
    // Holds each row long enough for the two requests to overlap.
    await query(url, `create function ledger.hold() returns trigger language plpgsql as $f$ begin
        perform pg_sleep(0.5); return new; end $f$;
      create trigger hold after update on ledger.wallets for each row execute function ledger.hold()`);
    const deadlocks = async () => Number((await query(url, "select deadlocks from pg_stat_database where datname = current_database()"))[0].deadlocks);

    const swaps = await Promise.all([post("/swap", { a, b, n: 1 }), post("/swap", { a: b, b: a, n: 1 })]);
    const codes = swaps.map((r) => r.status).sort();
    const overtaken = swaps.filter((r) => r.status === 409).map((r) => JSON.parse(r.body).code);
    check(
      "swapped: two handlers that change two rows in opposite order do not deadlock",
      codes[0] === 204 && codes[1] === 409 && overtaken[0] === "problem.version-conflict" && (await balances()).reduce((x, y) => x + y) === 0 && (await deadlocks()) === 0,
      { swaps, deadlocks: await deadlocks(), log: log() },
    );

    // Ids grow with time, so the row that gives up its code has the lower one once and
    // the higher one once.
    const seat = async (code) => idOf(await post("/seats", { code }));
    const lowGives = [await seat("s1"), await seat("t1")];
    const highGives = [await seat("t2"), await seat("s2")].reverse();
    const seated = [];
    for (const [[from, to], code] of [[lowGives, "s1"], [highGives, "s2"]])
      seated.push((await post("/reseat", { from, to, code })).status);
    check("unique: a row may take the value another gives up in the same handler", seated.every((s) => s === 204), { seated, log: log() });

    /** Two requests at once of which the database refuses one; both answers, the loser last. */
    const contend = async (first, second) => {
      const before = await balances();
      const [x, y] = await Promise.all([first(), second()]);
      const [won, lost, again] = x.status === 409 ? [y, x, first] : [x, y, second];
      return { won, lost, again, before, after: await balances() };
    };
    const refused = (lost) => {
      if (lost.status !== 409) return undefined;
      const { code, detail } = JSON.parse(lost.body);
      return code === "problem.concurrent-write" ? detail : undefined;
    };

    const shift = await contend(
      () => post("/workflows/shift", { a, b, n: 10 }),
      () => post("/workflows/shift", { a: b, b: a, n: 1 }),
    );
    const kept = Math.abs(shift.after[0] - shift.before[0]);
    const again = await shift.again();
    check(
      "deadlock: one of two crossing workflows answers 409, stores nothing and can be sent again",
      shift.won.status === 204 && refused(shift.lost)?.endsWith("It can be sent again as it is.") && (kept === 10 || kept === 1) && again.status === 204,
      { ...shift, again, log: log() },
    );

    const reserve = () => post("/reserve", { wallet: a });
    const reserved = await contend(reserve, reserve);
    check(
      "refused: one of two serializable handlers answers 409 and stores nothing",
      reserved.won.status === 204 && refused(reserved.lost) !== undefined && reserved.after[0] === reserved.before[0] + 1,
      { ...reserved, log: log() },
    );

    const receipt = () => post("/receipt", { wallet: a });
    const filed = await contend(receipt, receipt);
    check(
      "effects: the refusal says what may have happened outside the database",
      filed.won.status === 204 && refused(filed.lost)?.endsWith("this may have happened: a stored file was changed."),
      { ...filed, log: log() },
    );
  });

/** Print the checks for both adapters; returns how many failed. */
export async function reportSaveOrder(databaseUrl) {
  process.stdout.write("\n▶ save-order  [drizzle and mikroorm]\n");
  let failed = 0;
  for (const persistence of ["drizzle", "mikroorm"])
    for (const c of await checkSaves(databaseUrl, persistence)) {
      if (!c.ok) failed++;
      process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
    }
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportSaveOrder(url)) === 0 ? 0 : 1);
}
