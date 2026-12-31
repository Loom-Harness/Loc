// What a save of an aggregate with parts sends, on a real Postgres with each node persistence
// adapter: only the rows that changed, in a number of statements that does not follow the
// number of parts.
//
//   added     one part added to a thousand is one written row
//   removed   six hundred parts dropped at once leave in few statements
//   untouched a change of the root writes no row below it, whatever types the parts store
//   counted   that change sends the same statements for one line as for twenty
//   one       a changed part, a changed list and a changed reference write their own rows
//   order     a part changed in place keeps its position
//   twice     the second save of a row in one transaction is compared with the first one's rows
//
//   DATABASE_URL=… [PARTS=5000] node part-batches.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  deployable d { platform: __PLATFORM__ contexts: [Store] resources: [st] serves: A port: 4000 }
}
language Domain { term Box { plural: Boxes } }
`;

const checkParts = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, MODEL, { dir: "d", name: "part_batches" }, async ({ url, post, check, log }) => {
    const box = idOf(await post("/boxes", { name: "b" }));
    await query(url, `insert into store.thing (id, box_id, sku)
        select gen_random_uuid(), '${box}', case when i <= ${DROPPED} then 'x' else 'y' end || i from generate_series(1, ${PARTS}) i;
      create table store.sent(op text, line boolean);
      create function store.sent() returns trigger language plpgsql as $f$ begin
        insert into store.sent values (tg_op, tg_level = 'ROW'); return null; end $f$;
      create trigger written after insert or update or delete on store.thing for each row execute function store.sent();
      create trigger sent after insert or delete on store.thing for each statement execute function store.sent()`);
    const count = async () => (await query(url, `select count(*)::int as n from store.thing`))[0].n;
    const act = async (path, body) => {
      await query(url, "truncate store.sent");
      const from = performance.now();
      const { status } = await post(`/boxes/${box}/${path}`, body);
      const ms = Math.round(performance.now() - from);
      const [{ sent, rows }] = await query(url, "select count(*) filter (where not line)::int as sent, count(*) filter (where line)::int as rows from store.sent");
      return { status, statements: sent, rows, ms, parts: await count() };
    };
    const added = await act("put", { sku: "new" });
    check(`added: one of ${added.parts} parts is written in one statement (${added.ms} ms)`, added.status < 300 && added.parts === PARTS + 1 && added.statements === 1 && added.rows === 1, { added, log: log() });
    const removed = await act("drop", { kind: "x" });
    check(`removed: ${DROPPED} parts leave in ${removed.statements} statements (${removed.ms} ms)`, removed.status < 300 && removed.parts === PARTS + 1 - DROPPED && removed.statements <= Math.ceil(DROPPED / 500) && removed.rows === DROPPED, { removed, log: log() });
  });

/** An aggregate with every kind of table below its root, and every type a part stores. */
const ORDER = `
system Orders {
  subdomain S {
    context Store has handlers {
      enum Kind { small big }
      valueObject Size { w: int  price: money }
      valueObject Note { text: string  cost: money }
      aggregate Item has crud { name: string }
      aggregate Order {
        ref: string
        tags: Note[]
        items: Item id[]
        contains lines: Line[]
        contains box: Box?
        entity Line {
          sku: string  qty: int  much: long  rate: decimal  price: money  open: bool  due: date  at: datetime
          code: guid  kind: Kind  raw: json  item: Item id  size: Size
          words: string[]  prices: money[]  rates: decimal[]  none: string?
          notes: Note[]
          contains subs: Sub[]
        }
        entity Sub { n: int }
        entity Box { w: int }
        create(ref: string) { ref := ref }
        operation fill(item: Item id, code: guid, raw: json, price: money) {
          tags := [Note { text: "a", cost: 1.5 }, Note { text: "b", cost: 2 }]
          items += item
          box := Box { w: 1 }
          lines += Line {
            sku: "s", qty: 1, much: 9000000000, rate: 1.25, price: price, open: true, due: today(), at: now(),
            code: code, kind: big, raw: raw, item: item, size: Size { w: 2, price: 3.1 },
            words: ["x", "y"], prices: [price, price], rates: [0.5], none: null,
            notes: [Note { text: "n", cost: 0.1 }], subs: [Sub { n: 1 }]
          }
        }
        operation rename(ref: string) { ref := ref }
        operation count(line: Line id, qty: int) {
          let l = lines.get(line)
          l.qty := qty
        }
        operation note(line: Line id, text: string) {
          let l = lines.get(line)
          l.notes += Note { text: text, cost: 1 }
        }
        operation refer(item: Item id) { items += item }
        operation add(n: int) { box := Box { w: n } }
        operation clear() { box := null }
      }
      command AddThenClear { order: Order id  n: int }
      commandHandler AddAndClear(c: AddThenClear) {
        let added = Order.get(c.order)
        added.add(c.n)
        let cleared = Order.get(c.order)
        cleared.clear()
      }
    }
  }
  api A has routes(of: S) { route POST "/add-and-clear/{order}" send Store.AddThenClear }
  storage pg { type: postgres }
  resource st { for: Store, kind: state, use: pg }
  deployable d { platform: __PLATFORM__ contexts: [Store] resources: [st] serves: A port: 4000 }
}
language Domain {
  term Item { plural: Items } term Order { plural: Orders } term Line { plural: Lines }
  term Sub { plural: Subs } term Box { plural: Boxes }
}
`;

/** Loaded before the app: appends each statement the app's `pg` client sends to `file`. */
export const recorder = (file) => `
import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
let pg;
try { pg = createRequire(process.cwd() + "/index.js")("pg"); } catch {}
if (pg) {
  const query = pg.Client.prototype.query;
  pg.Client.prototype.query = function (config, ...rest) {
    appendFileSync(${JSON.stringify(file)}, JSON.stringify(typeof config === "string" ? config : config.text) + "\\n");
    return query.call(this, config, ...rest);
  };
}
`;

async function checkChanges(databaseUrl, persistence) {
  const dir = mkdtempSync(join(tmpdir(), "loom-sent-"));
  const [sent, preload] = [join(dir, "sent"), join(dir, "record.mjs")];
  writeFileSync(sent, "");
  writeFileSync(preload, recorder(sent));
  const vars = { NODE_OPTIONS: `--import ${preload}` };
  try {
    return await booted(databaseUrl, persistence, ORDER, { dir: "d", name: "save_changes", vars }, async ({ url, post, send, check, log }) => {
      const item = idOf(await post("/items", { name: "i" }));
      const other = idOf(await post("/items", { name: "j" }));
      const order = async (lines) => {
        const id = idOf(await post("/orders", { ref: "r" }));
        for (let i = 0; i < lines; i++) {
          const res = await post(`/orders/${id}/fill`, { item, code: item, raw: { b: [1, { c: null }], a: "t" }, price: "10.5" });
          if (res.status >= 300) throw new Error(`fill: ${res.status} ${res.body}\n${log()}`);
        }
        return id;
      };
      const [one, twenty] = [await order(1), await order(20)];
      // The index makes Postgres store a line whose `qty` changes as a new row at the end.
      await query(url, `create index on store.lines (qty);
        create table store.written(name text, op text);
        create function store.written() returns trigger language plpgsql as $f$ begin
          insert into store.written values (tg_table_name, lower(tg_op)); return null; end $f$;
        do $d$ declare t text; begin
          for t in select table_name from information_schema.tables where table_schema = 'store' and table_name <> 'written' and table_type = 'BASE TABLE' loop
            execute format('create trigger written after insert or update or delete on store.%I for each row execute function store.written()', t);
          end loop; end $d$`);
      const act = async (path, body) => {
        await query(url, "truncate store.written");
        writeFileSync(sent, "");
        const { status, body: answer } = await post(path, body);
        const rows = await query(url, "select name, op, count(*)::int as n from store.written group by 1, 2 order by 1, 2");
        const statements = readFileSync(sent, "utf8").split("\n").filter(Boolean);
        return { status, answer, wrote: rows.map((r) => `${r.n} ${r.name} ${r.op}`).join(", "), statements };
      };
      const expect = (label, res, wrote) =>
        check(`${label}: ${wrote}`, res.status < 300 && res.wrote === wrote, { ...res, log: res.status < 300 ? undefined : log() });

      const small = await act(`/orders/${one}/rename`, { ref: "x" });
      const large = await act(`/orders/${twenty}/rename`, { ref: "x" });
      expect("untouched, one line", small, "1 orders update");
      expect("untouched, twenty lines", large, "1 orders update");
      check(`counted: ${small.statements.length} statements for one line, ${large.statements.length} for twenty`, small.statements.length > 0 && small.statements.length === large.statements.length, { small: small.statements, large: large.statements });

      const stored = async () => (await query(url, `select id, qty from store.lines where order_id = '${twenty}' order by id`));
      const lines = await stored();
      const third = lines[2].id;
      expect("one changed line", await act(`/orders/${twenty}/count`, { line: third, qty: 7 }), "1 lines update, 1 orders update");
      check("one changed line: the value is stored", (await stored())[2].qty === 7, await stored());
      expect("one changed list", await act(`/orders/${twenty}/note`, { line: third, text: "m" }), "1 line_notes delete, 2 line_notes insert, 1 orders update");
      expect("one added reference", await act(`/orders/${twenty}/refer`, { item: other }), "1 order_items insert, 1 orders update");
      expect("a reference held already", await act(`/orders/${twenty}/refer`, { item: other }), "1 orders update");
      const listed = JSON.parse((await send("GET", `/orders/${twenty}`)).body).lines;
      check("order: the changed line keeps its position", JSON.stringify(listed.map((l) => l.id)) === JSON.stringify(lines.map((l) => l.id)), listed);

      const twice = await act(`/add-and-clear/${twenty}`, { n: 5 });
      const boxes = (await query(url, `select count(*)::int as n from store.boxes where order_id = '${twenty}'`))[0].n;
      check("twice: the part the first save added is gone after the second", twice.status < 300 && boxes === 0, { twice, boxes, log: log() });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Print the checks for both adapters; returns how many failed. */
export async function reportPartBatches(databaseUrl) {
  process.stdout.write("\n▶ part-batches  [drizzle and mikroorm]\n");
  let failed = 0;
  for (const persistence of ["drizzle", "mikroorm"])
    for (const c of [...(await checkParts(databaseUrl, persistence)), ...(await checkChanges(databaseUrl, persistence))]) {
      if (!c.ok) failed++;
      process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
    }
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportPartBatches(url)) === 0 ? 0 : 1);
}
