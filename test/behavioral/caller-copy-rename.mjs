// The rename of a field of the caller's copy (`src/system/caller-copy-renames.ts`)
// on stored rows: the migration step a recorded database owes, run on Postgres.
// The key moves with its value at every place a copy is stored, a row without
// the key and every other value stay as they are, and a second run changes
// nothing.
//
//   node caller-copy-rename.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { PGlite } from "@electric-sql/pglite";

const OUT = (p) => import(new URL(`../../out/${p}`, import.meta.url).href);
/** The rename under test; the compiler's own list is what its versions renamed. */
const RENAMES = [{ from: "ownTenant", to: "homeTenant" }];
const json = (v) => JSON.stringify(v);

/** The audit store and an outbox as a recorded chain holds them. */
async function recorded() {
  const { AUDIT_STORE } = await OUT("util/builtin-aggregates.js");
  const { DELIVERY_COLUMNS } = await OUT("ir/plan/delivery.js");
  const { snake } = await OUT("util/naming.js");
  const column = (name, kind) => ({ name, type: { kind }, nullable: true });
  const table = (schema, name, columns) => ({
    name,
    schema,
    ownerModule: "Desk",
    columns,
    primaryKey: ["id"],
    foreignKeys: [],
    indexes: [],
  });
  return {
    schemaVersion: 1,
    tables: [
      table("desk", "audit_entries", [
        column("id", "text"),
        ...AUDIT_STORE.fields.map((f) =>
          column(snake(f.column), f.column === "actor" ? "json" : "text"),
        ),
      ]),
      table("d", "__outbox", [
        column("id", "text"),
        column("payload", "json"),
        ...DELIVERY_COLUMNS.map((c) => column(c.name, c.name === "origin" ? "json" : "text")),
      ]),
    ],
  };
}

export async function runCallerCopyRenameChecks() {
  const { callerCopyRenames } = await OUT("system/caller-copy-renames.js");
  const head = await recorded();
  const { steps } = callerCopyRenames(head, head, RENAMES);
  const pg = new PGlite();
  const checks = [];
  const check = (name, got, want) =>
    checks.push({ name, ok: json(got) === json(want), detail: `got ${json(got)}` });
  try {
    for (const t of head.tables) {
      const columns = t.columns.map((c) => `"${c.name}" ${c.type.kind === "json" ? "jsonb" : "text"}`);
      await pg.exec(`create schema "${t.schema}"; create table "${t.schema}"."${t.name}" (${columns.join(", ")})`);
    }
    const person = { id: "ann", ownTenant: "A1", permissions: ["x"] };
    const system = { id: "sys", ownTenant: null };
    const audit = (id, actor) =>
      pg.query(`insert into desk.audit_entries (id, actor) values ($1, $2)`, [id, actor && json(actor)]);
    await audit("1-person", person);
    await audit("2-system", system);
    await audit("3-new", { id: "bob", homeTenant: "B1" });
    await audit("4-none", null);
    const origin = { tenant: "A1", causedBy: null, actor: system, cause: person };
    await pg.query(`insert into d.__outbox (id, payload, origin) values ($1, $2, $3)`, [
      "1", json({ type: "Filed", note: "ownTenant", __origin: origin }), json(origin),
    ]);
    await pg.query(`insert into d.__outbox (id, payload) values ('2', $1)`, [
      json({ type: "Ticked", __origin: null }),
    ]);

    const run = async () => {
      for (const s of steps) await pg.exec(s.sql);
      const a = await pg.query(`select actor from desk.audit_entries order by id`);
      const o = await pg.query(`select payload, origin from d.__outbox order by id`);
      return { actors: a.rows.map((r) => sorted(r.actor)), outbox: o.rows.map(sorted) };
    };
    const once = await run();
    const personNow = { homeTenant: "A1", id: "ann", permissions: ["x"] };
    const systemNow = { homeTenant: null, id: "sys" };
    check("an audit row keeps each value under the new name", once.actors, [
      personNow, systemNow, { homeTenant: "B1", id: "bob" }, null,
    ]);
    const originNow = { actor: systemNow, cause: personNow, causedBy: null, tenant: "A1" };
    check("a waiting or parked delivery names both copies the new way", once.outbox, [
      { origin: originNow, payload: { __origin: originNow, note: "ownTenant", type: "Filed" } },
      { origin: null, payload: { __origin: null, type: "Ticked" } },
    ]);
    check("a second run changes nothing", await run(), once);
  } finally {
    await pg.close();
  }
  return checks;
}

/** `v` with its keys in order: jsonb keeps its own. */
function sorted(v) {
  if (Array.isArray(v) || v === null || typeof v !== "object") return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
}

if (import.meta.url === new URL(process.argv[1] ?? "", "file:").href) {
  const checks = await runCallerCopyRenameChecks();
  for (const c of checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.ok ? "" : ` — ${c.detail}`}`);
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
}
