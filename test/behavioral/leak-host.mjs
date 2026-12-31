// The PGlite host of the attack sweep (`src/conformance/sweep.ts`): a booted
// generated node app, its database and its mounted route table, handed to the
// sweep as a `SweepHost`.  Bundled into each case's worker by run-leaks.mjs.

import { appendFileSync } from "node:fs";

const CLAIMS_HEADER = "x-sweep-claims";

/** The verifier the sweep registers in place of the app's own: the caller is
 *  the claims the request carries, and no header is no credential.  Whether a
 *  forged token is refused is the `authn` probes' question, not this one's. */
export function sweepVerifier(req) {
  const h = req.headers.get(CLAIMS_HEADER);
  return h ? JSON.parse(Buffer.from(h, "base64").toString("utf8")) : null;
}

function uploadForm(text) {
  const form = new FormData();
  form.append("file", new Blob([text], { type: "text/plain" }), "sweep.txt");
  return form;
}

const q = (id) => `"${id.replaceAll('"', '""')}"`;
const qualified = (t) => t.split(".").map(q).join(".");

export async function sweepHost({ app, pglites, scrapeToken, random }) {
  const tables = await tablesOf(pglites);
  const send = (caller, req) =>
    app.fetch(
      new Request(`http://localhost:3000${req.path}`, {
        method: req.method,
        headers: {
          ...req.headers,
          ...(caller.claims ? { [CLAIMS_HEADER]: Buffer.from(JSON.stringify(caller.claims)).toString("base64") } : {}),
        },
        ...(req.file !== undefined ? { body: uploadForm(req.file) } : req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
      }),
    );
  const doc = await app.fetch(
    new Request("http://localhost:3000/openapi.json", { headers: { authorization: `Bearer ${scrapeToken}` } }),
  );
  if (!doc.ok) throw new Error(`/openapi.json answered ${doc.status}`);

  async function snapshot() {
      await settled(pglites, tables);
      const out = new Map();
      for (const [i, pg] of pglites.entries()) {
        const own = tables.filter((t) => t.db === i);
        if (own.length === 0) continue;
        const sql = own
          .map((t) => `select '${t.id.replaceAll("'", "''")}' as t, (select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)::text from ${qualified(t.name)} x) as rows`)
          .join(" union all ");
        for (const { t, rows } of (await pg.query(sql)).rows) {
          const table = own.find((x) => x.id === t);
          // The text is compared first, so an untouched table keeps its map.
          if (table.text !== rows) {
            table.text = rows;
            table.map = new Map(JSON.parse(rows).map((r) => [keyOf(table, r), r]));
          }
          out.set(t, table.map);
        }
      }
      return out;
    }

  return {
    openapi: await doc.json(),
    mounted: mountedRoutes(app),
    random,
    async send(caller, req) {
      const res = await send(caller, req);
      const headers = {};
      res.headers.forEach((v, k) => { headers[k] = v; });
      if ((headers["content-type"] ?? "").includes("text/event-stream")) {
        await res.body?.cancel();
        return { status: res.status, headers, body: "", stream: true };
      }
      const body = await res.text();
      if (process.env.LOOM_SWEEP_TRACE) {
        appendFileSync(process.env.LOOM_SWEEP_TRACE, `${caller.name} ${req.method} ${req.path} ${JSON.stringify(req.body) ?? ""} -> ${res.status} ${body}\n`);
      }
      return { status: res.status, headers, body };
    },
    async listen(caller, req) {
      const res = await send(caller, req);
      let text = "";
      if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
        text = await res.text();
        return { text: () => text, close: async () => {} };
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const done = (async () => {
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) return;
          text += decoder.decode(value, { stream: true });
        }
      })().catch(() => {});
      return {
        text: () => text,
        close: async () => { await reader.cancel().catch(() => {}); await done; },
      };
    },
    snapshot,
    db: {
    async restore(to) {
      const now = await snapshot();
      for (const [i, pg] of pglites.entries()) {
        const touched = tables.filter((t) => t.db === i && now.get(t.id) !== to.get(t.id));
        if (touched.length === 0) continue;
        await pg.transaction(async (tx) => {
          await tx.exec("set local session_replication_role = replica");
          for (const t of touched) await tx.exec(`delete from ${qualified(t.name)}`);
          for (const t of touched) {
            const cols = t.columns.filter((c) => !c.generated).map((c) => q(c.name)).join(", ");
            await tx.query(
              `insert into ${qualified(t.name)} (${cols}) overriding system value select ${cols} from jsonb_populate_recordset(null::${qualified(t.name)}, $1::jsonb)`,
              [JSON.stringify([...to.get(t.id).values()])],
            );
          }
        });
        for (const t of touched) {
          // Same rows, so the next snapshot is the same map object.
          t.text = (await pg.query(`select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)::text as rows from ${qualified(t.name)} x`)).rows[0].rows;
          t.map = to.get(t.id);
        }
      }
    },
    async update(id, key, set) {
      const t = tables.find((x) => x.id === id);
      const row = t.map.get(key);
      const sets = Object.keys(set).map((c, i) => `${q(c)} = $${i + 1}`).join(", ");
      const where = t.key.map((c) => `${q(c)}::text = '${String(row[c]).replaceAll("'", "''")}'`).join(" and ");
      await pglites[t.db].query(`update ${qualified(t.name)} set ${sets} where ${where}`, Object.values(set));
    },
    async insert(bare, values) {
      const t = tables.find((x) => x.name.slice(x.name.lastIndexOf(".") + 1) === bare);
      if (!t) return false;
      const row = {};
      for (const c of t.columns) {
        if (c.name in values) row[c.name] = values[c.name];
        else if (!c.nullable && !c.hasDefault && !c.generated) row[c.name] = filler(c.type);
      }
      const cols = Object.keys(row).map(q).join(", ");
      try {
        await pglites[t.db].query(
          `insert into ${qualified(t.name)} (${cols}) select ${cols} from jsonb_populate_record(null::${qualified(t.name)}, $1::jsonb)`,
          [JSON.stringify(row)],
        );
        return true;
      } catch {
        return false;
      }
    },
    },
  };
}

const keyOf = (t, r) => t.key.map((c) => String(r[c])).join("|");

function filler(type) {
  if (/^(integer|bigint|numeric|smallint|double|real)/.test(type)) return 1;
  if (type === "boolean") return false;
  if (type === "uuid") return crypto.randomUUID();
  if (/^timestamp|^date/.test(type)) return "2031-01-01T00:00:00Z";
  if (/^json/.test(type)) return {};
  return "sweep";
}

/** Every table of every database, with its key: the primary key, or the whole
 *  row for a table without one.  Migration ledgers are left out.  Each database
 *  has the runtime's own tables, so a later one's are told apart by `id`. */
async function tablesOf(pglites) {
  const out = [];
  for (const [db, pg] of pglites.entries()) {
    const cols = (await pg.query(
      `select table_schema as s, table_name as t, column_name as c, data_type as type, is_nullable = 'YES' as nullable,
              column_default is not null as d, is_generated = 'ALWAYS' as g
         from information_schema.columns join information_schema.tables using (table_schema, table_name)
        where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')
        order by table_schema, table_name, ordinal_position`,
    )).rows;
    const keys = (await pg.query(
      `select n.nspname as s, c.relname as t, a.attname as c from pg_index i
         join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey) where i.indisprimary`,
    )).rows;
    for (const c of cols) {
      if (/migrations$/.test(c.t)) continue;
      const name = `${c.s}.${c.t}`;
      let t = out.find((x) => x.db === db && x.name === name);
      if (!t) {
        t = { db, id: out.some((x) => x.name === name) ? `db${db + 1}/${name}` : name, name, columns: [], key: keys.filter((k) => k.s === c.s && k.t === c.t).map((k) => k.c), text: undefined, map: new Map() };
        out.push(t);
      }
      t.columns.push({ name: c.c, type: c.type, nullable: c.nullable, hasDefault: c.d, generated: c.g });
    }
  }
  for (const t of out) if (t.key.length === 0) t.key = t.columns.map((c) => c.name);
  return out;
}

/** Wait (bounded) until no outbox row is pending, so what a request set off
 *  has happened before the state is read.  A delivery waiting for its next try is
 *  made due at once, as the app's own test `settle` does: one that keeps failing
 *  then parks in seconds.  A row behind a parked one of its key is delivered only when an
 *  operator retries or discards that one, so nothing waits for it. */
async function settled(pglites, tables) {
  const outboxes = tables.filter((t) => /outbox$/.test(t.name) && t.columns.some((c) => c.name === "dispatched_at"));
  const until = Date.now() + 5000;
  while (outboxes.length > 0 && Date.now() < until) {
    let pending = 0;
    for (const t of outboxes) {
      if (t.columns.some((c) => c.name === "next_attempt_at"))
        await pglites[t.db].query(`update ${qualified(t.name)} set next_attempt_at = null where dispatched_at is null and dead_at is null and next_attempt_at is not null`);
      const dead = t.columns.some((c) => c.name === "dead_at") ? " and dead_at is null" : "";
      const held = dead && t.columns.some((c) => c.name === "order_key")
        ? ` and not exists (select 1 from ${qualified(t.name)} p where p.dead_at is not null and p.dispatched_at is null and p.destination = o.destination and p.order_key = o.order_key and p.position < o.position)`
        : "";
      pending += (await pglites[t.db].query(`select count(*)::int as n from ${qualified(t.name)} o where dispatched_at is null${dead}${held}`)).rows[0].n;
    }
    if (pending === 0) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** The routes Hono mounts, spelled as OpenAPI paths.  Middleware (`ALL`) and
 *  wildcards carry no route of their own. */
function mountedRoutes(app) {
  const seen = new Map();
  for (const r of app.routes) {
    if (r.method === "ALL" || r.path.includes("*")) continue;
    const path = r.path.replace(/:([A-Za-z0-9_]+)(\{[^}]*\})?\??/g, "{$1}");
    seen.set(`${r.method} ${path}`, { method: r.method, path });
  }
  return [...seen.values()];
}
