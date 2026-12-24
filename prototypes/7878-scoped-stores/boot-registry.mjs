// The tenant switch: the registry read by a caller who is not admitted yet, and the
// access record, which stays whatever becomes of the request.  For the app of
// test/fixtures/corpus/access-record.ddd.
//   node boot-registry.mjs <app dir> <database url> <port>
import { as, boot } from "./harness.mjs";

const { db, call, state, finish } = await boot(...process.argv.slice(2));
const acme = "00000000-0000-4000-8000-0000000000a1", globex = "00000000-0000-4000-8000-0000000000b2";
const into = (tenant, reason) => ({ "x-tenant-context": tenant, ...(reason && { "x-access-reason": reason }) });
const st = (r) => r.status;
const records = async () => (await db.query(`select actor, reason, count, tenant_id t from directory.access_records order by reason`)).rows.map((r) => `${r.actor} | ${r.reason} | ${r.count} | ${r.t === globex ? "globex" : r.t}`);
const sam = as("sam", acme, "support"), ann = as("ann", acme), out = {};

out.switches = {
  support: st(await call(sam, "GET", "/notes", undefined, into(globex, "ticket 1"))),
  again: st(await call(sam, "GET", "/notes", undefined, into(globex, "ticket 1"))),
  noReason: st(await call(sam, "GET", "/notes", undefined, into(globex))),
  clerk: st(await call(ann, "GET", "/notes", undefined, into(globex, "curious"))),
  unknown: st(await call(sam, "GET", "/notes", undefined, into("00000000-0000-4000-8000-0000000000ff", "typo"))),
  notAnId: st(await call(sam, "GET", "/notes", undefined, into("globex", "typo"))),
  home: st(await call(sam, "GET", "/notes", undefined, into(acme))),
};
out.written = st(await call(sam, "POST", "/notes", { text: "checked" }, into(globex, "ticket 2")));
out.note = (await db.query(`select tenant_id = $1 as globex from books.notes`, [globex])).rows;

// The request fails and rolls back, keyed or not: "support entered" stays.
await db.query(`create function no() returns trigger language plpgsql as $$ begin if new.text = 'refused' then raise exception 'no'; end if; return new; end $$`);
await db.query(`create trigger no before insert on books.notes for each row execute function no()`);
out.failed = st(await call(sam, "POST", "/notes", { text: "refused" }, into(globex, "ticket 3")));
out.failedKeyed = st(await call(sam, "POST", "/notes", { text: "refused" }, { ...into(globex, "ticket 4"), "idempotency-key": "k" }));
out.notes = (await db.query(`select count(*)::int n from books.notes`)).rows[0].n;
// 20 first entries at once are one row.
await Promise.all(Array.from({ length: 20 }, () => call(sam, "GET", "/notes", undefined, into(globex, "ticket 5"))));
out.records = await records();
out.errors = [...new Set([...state.log.matchAll(/"error":"([^"]*ambient[^"]*|[^"]*currentUser[^"]*)"/g)].map((m) => m[1]))];
await finish(out);
