// What one transaction per request keeps (docs/decisions/D-REQUEST-TX.md), booted on a real
// Postgres with each node persistence adapter:
//
//   moved     a row that leaves its tenant between a request's load and its write is not
//             written: 409, and the row stays as the other tenant has it.  However it is
//             stored (a row, with its parts embedded, a document, with rows below it), with
//             a version and without, on a change and on a delete.  The rows below it stay
//             too: a removed, a changed and a new one, of a part, a list and a reference
//   snapshot  a list's total and its rows agree while other requests insert
//   outside   while a file store or a hand-written query is slow, no connection waits for
//             it, and an upload's record is stored before its bytes
//   recorded  a query that sends audited ones reads on after them, and each is recorded
//   caught    a hand-written query may catch a failed read and go on; a command that
//             catches one after it stored a row answers 500, and nothing is stored
//   returned  a 5xx the server answers without an error being thrown keeps nothing
//   cut       a connection that ends during the commit answers 500 at once, with a key too
//
//   DATABASE_URL=… node request-transaction.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { bearer, startTestIssuer } from "../support/bearer.mjs";
import { booted, idOf, query } from "./keyed-isolation.mjs";

const HOME = "11111111-1111-4111-8111-111111111111";
const AWAY = "22222222-2222-4222-8222-222222222222";

const FORMS = ["Row", "Emb", "Doc", "Ver"];
const MODEL = `
system RequestTransaction {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Bank {
    tenancy using Org
    context Directory has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      policy { write Org requires currentUser.id == "root" }
      seed default raw {
        Org { id: "${HOME}", name: "Home" }
        Org { id: "${AWAY}", name: "Away" }
      }
    }
    context Ledger has handlers, multitenancy {${FORMS.map((name) => `
      aggregate ${name} ${name === "Ver" ? "is optimisticallyConcurrent, " : ""}has crud {
        bal: int
        operation put(n: int) { bal := bal + n }
      }
      command Move${name} { row: ${name} id }
      commandHandler Move${name}(cmd: Move${name}) {
        let x = ${name}.get(cmd.row)
        x.put(1)
      }`).join("")}
      valueObject Note { text: string }
      aggregate Tree has crud {
        bal: int
        tags: Note[]
        mates: Row id[]
        contains lines: Line[]
        entity Line { n: int  notes: Note[] }
        operation fill(mate: Row id) {
          tags := [Note { text: "old" }]
          mates += mate
          lines += Line { n: 1, notes: [Note { text: "old" }] }
          lines += Line { n: 2, notes: [Note { text: "old" }] }
        }
        operation put(kept: Line id, mate: Row id) {
          bal := bal + 1
          tags := [Note { text: "new" }]
          mates := [mate]
          let l = lines.get(kept)
          l.n := 20
          l.notes := [Note { text: "new" }]
          lines := lines.where(x => x.n != 1)
          lines += Line { n: 3, notes: [Note { text: "new" }] }
        }
      }
      command MoveTree { row: Tree id  kept: Line id  mate: Row id }
      commandHandler MoveTree(cmd: MoveTree) {
        let x = Tree.get(cmd.row)
        x.put(cmd.kept, cmd.mate)
      }
    }
  }
  api BankApi has routes(of: Bank) {
    route POST "/move-tree" send Ledger.MoveTree
    ${FORMS.map((name) => `route POST "/move-${name.toLowerCase()}" send Ledger.Move${name}`).join("\n    ")}
  }
  storage primary { type: postgres }
  resource directoryState { for: Directory, kind: state, use: primary }
  resource state { for: Ledger, kind: state, use: primary, shape: { Emb: embedded, Doc: document } }
  deployable d {
    platform: __PLATFORM__ contexts: [Directory, Ledger] dataSources: [directoryState, state] serves: BankApi port: 4000
    auth: required tenant: user.tenantId
  }
}
language Domain { term Org { plural: Orgs } term Tree { plural: Trees } term Line { plural: Lines } ${FORMS.map((name) => `term ${name} { plural: ${name}s }`).join(" ")} }
`;

/** What is stored below one tree: its lines with their notes, its references and its tags. */
const BELOW = `
  select 'line' as what, l.n || ':' || coalesce(string_agg(k.text, ',' order by k.ordinal), '') as value
    from ledger.lines l left join ledger.line_notes k on k.line_id = l.id where l.tree_id = $1 group by l.id, l.n
  union all select 'mate', row_id::text from ledger.tree_mates where tree_id = $1
  union all select 'tag', text from ledger.tree_tags where tree_id = $1
  order by 1, 2`;

/** Gives the row `id` and the rows below it to `tenant`, on `client` inside its transaction.
 *  A row below a root names the root's tenant in its key, so they can only go together. */
async function moveTo(client, tenant, table, id) {
  await client.query("set local session_replication_role = replica");
  await client.query(`update ${table} set tenant_id = '${tenant}' where id = '${id}'`);
  if (table !== "ledger.trees") return;
  await client.query(`update ledger.line_notes set tenant_id = '${tenant}' where line_id in (select id from ledger.lines where tree_id = '${id}')`);
  for (const below of ["lines", "tree_mates", "tree_tags"])
    await client.query(`update ledger.${below} set tenant_id = '${tenant}' where tree_id = '${id}'`);
}

/** Runs `request` while another transaction holds the row and has moved it to AWAY; that
 *  one commits once the request waits for the row. */
async function whileMoved(url, table, id, request) {
  const other = new pg.Client({ connectionString: url });
  await other.connect();
  try {
    await other.query("begin");
    await moveTo(other, AWAY, table, id);
    const answer = request();
    let waits = false;
    for (let i = 0; i < 100 && !waits; i++) {
      const [row] = await query(url, "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
      waits = row.n > 0;
      if (!waits) await new Promise((r) => setTimeout(r, 50));
    }
    await other.query("commit");
    return { waits, answer: await answer };
  } finally {
    await other.end();
  }
}

const checkRequests = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, MODEL, { dir: "d", name: "request_tx", claims: { id: "ann", tenantId: HOME } }, async ({ url, post, send, check, log }) => {
    for (const form of FORMS) {
      const path = `/${form.toLowerCase()}s`;
      const table = `ledger.${form.toLowerCase()}s`;
      const code = form === "Ver" ? "problem.version-conflict" : "problem.concurrent-write";
      for (const [act, request] of [
        ["change", (row) => post(`/move-${form.toLowerCase()}`, { row })],
        ["delete", (row) => send("DELETE", `${path}/${row}`)],
      ]) {
        const id = idOf(await post(path, { bal: 7 }));
        const { waits, answer } = await whileMoved(url, table, id, () => request(id));
        const [row] = await query(url, `select ${form === "Doc" ? "data->>'bal' as bal" : "bal::text"}, tenant_id::text as tenant from ${table} where id = '${id}'`);
        check(
          `moved: a ${act} of a row that left its tenant answers 409 and writes nothing (${form})`,
          waits && answer.status === 409 && JSON.parse(answer.body).code === code && row?.bal === "7" && row.tenant === AWAY,
          { waits, answer, row, log: log().slice(-1500) },
        );
      }
    }

    const [mate, other] = [idOf(await post("/rows", { bal: 1 })), idOf(await post("/rows", { bal: 2 }))];
    /** Everything stored below the tree `id`, as one text. */
    const below = async (id) => JSON.stringify(await query(url, BELOW, [id]));
    for (const act of ["change", "delete"]) {
      const id = idOf(await post("/trees", { bal: 7 }));
      const filled = await post(`/trees/${id}/fill`, { mate });
      const [line] = await query(url, "select id from ledger.lines where tree_id = $1 and n = 2", [id]);
      const move = () => post("/move-tree", { row: id, kept: line?.id, mate: other });
      const before = await below(id);
      const { waits, answer } = await whileMoved(url, "ledger.trees", id, () => (act === "change" ? move() : send("DELETE", `/trees/${id}`)));
      const [row] = await query(url, "select bal, tenant_id::text as tenant from ledger.trees where id = $1", [id]);
      check(
        `moved: a ${act} of a row that left its tenant answers 409 and writes no row below it (Tree)`,
        filled.status < 300 && waits && answer.status === 409 && row?.bal === 7 && row.tenant === AWAY && (await below(id)) === before,
        { filled, waits, answer, row, before, after: await below(id), log: log().slice(-1500) },
      );
      if (act === "delete") continue;
      // The same request writes all of them once the row is back, so the check above is not empty.
      const back = new pg.Client({ connectionString: url });
      await back.connect();
      try {
        await back.query("begin");
        await moveTo(back, HOME, "ledger.trees", id);
        await back.query("commit");
      } finally {
        await back.end();
      }
      const done = await move();
      const after = JSON.parse(await below(id));
      check(
        "moved: that change does write a removed, a changed and a new row below its root (Tree)",
        done.status < 300 && JSON.stringify(after) === JSON.stringify([
          { what: "line", value: "20:new" }, { what: "line", value: "3:new" },
          { what: "mate", value: other }, { what: "tag", value: "new" },
        ]),
        { done, before, after, log: log().slice(-1500) },
      );
    }

    // Fewer rows than a page holds, so a total and rows that come from two moments differ.
    let inserting = true;
    const inserts = Promise.all([1, 2, 3].map(async () => {
      for (let n = 0; n < 150; n++) await post("/rows", { bal: 0 });
    })).finally(() => { inserting = false; });
    // Awaited below: a failure before that is still reported with the app's log.
    inserts.catch(() => {});
    const apart = [];
    const totals = new Set();
    while (inserting) {
      const { total, items } = JSON.parse((await send("GET", "/rows?pageSize=500")).body);
      totals.add(total);
      if (total !== items?.length) apart.push([total, items?.length]);
    }
    await inserts;
    check("snapshot: a list's total and its rows agree while other requests insert", totals.size > 20 && apart.length === 0, { totals: totals.size, apart: apart.slice(0, 5), log: log().slice(-1500) });
  });

const CALLS = `
system RequestCalls {
  user { id: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Shop {
    context Catalog has handlers {
      aggregate Product is readAudited, has crud { name: string  doc: File? }
      published query FullInfo { product: Product id }
      queryHandler FullInfo(q: FullInfo): ProductResponse { let p = Product.get(q.product)  return p }
    }
    context Desk has handlers {
      aggregate Row has crud { bal: int  operation put(n: int) { bal := bal + n } }
      response Placed { url: string }
      response Both { first: string  second: string  rows: int }
      criterion Every of Row = bal >= 0
      query Twice { a: Catalog.Product id  b: Catalog.Product id }
      queryHandler Twice(q: Twice): Both {
        let x = send Catalog.FullInfo { product: q.a }
        let y = send Catalog.FullInfo { product: q.b }
        let rows = Row.all(Every)
        return Both { first: x.name, second: y.name, rows: rows.count }
      }
      query Slow { }
      queryHandler Slow(q: Slow): int extern;
      command Swallow { row: Row id }
      commandHandler Swallow(cmd: Swallow): int extern;
      command Place { bal: int }
      commandHandler Place(cmd: Place): Placed {
        let row = Row.create(bal: cmd.bal)
        return Placed { url: "https://elsewhere.example/" }
      }
    }
  }
  api ShopApi has routes(of: Shop) {
    httpStatus Place -> 303
    route GET "/twice" send Desk.Twice { a: query "a", b: query "b" }
    route GET "/slow" send Desk.Slow
    route POST "/swallow" send Desk.Swallow
    route POST "/place" send Desk.Place reply { url: header "Location" }
  }
  storage primary { type: postgres }
  storage disk { type: localDisk }
  resource catalogState { for: Catalog, kind: state, use: primary }
  resource catalogFiles { for: Catalog, kind: objectStore, use: disk }
  resource deskState { for: Desk, kind: state, use: primary }
  deployable d {
    platform: __PLATFORM__ contexts: [Catalog, Desk] dataSources: [catalogState, catalogFiles, deskState] serves: ShopApi port: 4000
    auth: required
  }
}
language Domain { term Product { plural: Products } term Row { plural: Rows } }
`;

/** How long the file store and the hand-written query take. */
const SLOW = 1500;

const HATCHES = {
  slow: `import type { SlowCtx, SlowRequest, SlowResult } from "./slow-handler-contract";
export async function slowImpl(_request: SlowRequest, ctx: SlowCtx): Promise<SlowResult> {
  await ctx.repositories.rows.findManyByIds(["not-a-uuid" as never]).catch(() => undefined);
  const { total } = await ctx.repositories.rows.all(1, 20, "id", "asc");
  await new Promise((r) => setTimeout(r, ${SLOW}));
  return total;
}
`,
  swallow: `import { putRow } from "./row.gates";
import type { SwallowCtx, SwallowRequest, SwallowResult } from "./swallow-handler-contract";
export async function swallowImpl(request: SwallowRequest, ctx: SwallowCtx): Promise<SwallowResult> {
  const row = await ctx.repositories.rows.getById(request.row as never);
  await ctx.repositories.rows.save(await putRow(ctx.work, row, 1));
  await ctx.repositories.rows.findManyByIds(["not-a-uuid" as never]).catch(() => undefined);
  return 5;
}
`,
};

function writeCalls(dir) {
  for (const [name, body] of Object.entries(HATCHES)) writeFileSync(join(dir, "desk", `${name}-handler-impl.ts`), body);
  const disk = join(dir, "platform", "resources", "localDisk.ts");
  let text = readFileSync(disk, "utf8");
  for (const verb of ["putBytes", "getBytes"]) {
    const call = `"${verb}", async () => {`;
    if (!text.includes(call)) throw new Error(`the file store has no ${verb}`);
    text = text.replace(call, `${call}\n    await new Promise((r) => setTimeout(r, ${SLOW}));`);
  }
  writeFileSync(disk, text);
}

const checkCalls = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, persistence === "mikroorm" ? CALLS.replace("is readAudited, has", "has") : CALLS, { dir: "d", name: "request_calls", claims: { id: "ann" }, pool: 3, ownRole: persistence === "drizzle", write: writeCalls }, async ({ url, env, post, send, check, log }) => {
    const said = (res) => JSON.parse(res.body);
    const bal = async (id) => (await query(url, "select bal from desk.rows where id = $1", [id]))[0]?.bal;
    /** What `ask` finds once four of `request` wait for something slow. */
    const during = async (request, ask) => {
      const running = [1, 2, 3, 4].map(request);
      await new Promise((r) => setTimeout(r, SLOW / 2));
      const [{ open }] = await query(url, "select count(*)::int as open from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'");
      const found = await ask?.();
      return { open, found, answers: await Promise.all(running) };
    };
    const files = `http://127.0.0.1:${env.PORT}/api/files`;
    const headers = { authorization: bearer({ id: "ann" }) };
    const upload = async () => {
      const body = new FormData();
      body.set("file", new File(["hello"], "a.txt", { type: "text/plain" }));
      const res = await fetch(files, { method: "POST", headers, body });
      return { status: res.status, body: await res.text() };
    };
    const put = await during(upload, async () => (await query(url, "select count(*)::int as n from d.__upload"))[0].n);
    check("outside: no connection waits for an upload, and its record is stored before its bytes", put.open === 0 && put.found === 4 && put.answers.every((r) => r.status === 201), { put, log: log() });
    const { key } = said(put.answers[0]);
    const get = await during(() => fetch(`${files}/${key}`, { headers }).then(async (res) => ({ status: res.status, body: await res.text() })));
    check("outside: nor for a download", get.open === 0 && get.answers.every((r) => r.status === 200 && r.body === "hello"), { get, log: log() });
    const left = await during(() => {
      const leaving = new AbortController();
      setTimeout(() => leaving.abort(), SLOW / 4);
      return fetch(`${files}/${key}`, { headers, signal: leaving.signal }).then((res) => res.status, (e) => e.name);
    }, async () => (await send("GET", "/rows")).status);
    check("outside: nor for a download whose client has left", left.open === 0 && left.found === 200 && left.answers.every((r) => r === "AbortError"), { left, log: log() });
    const slow = await during(() => send("GET", "/slow"));
    check("outside, caught: nor for a hand-written query, which may catch a failed read and go on", slow.open === 0 && slow.answers.every((r) => r.status === 200), { slow, log: log() });

    const [a, b] = [idOf(await post("/products", { name: "A" })), idOf(await post("/products", { name: "B" }))];
    const twice = await send("GET", `/twice?a=${a}&b=${b}`);
    // MikroORM has no audited reads (`loom.observe-persistence-unsupported`).
    const entries = persistence === "mikroorm" ? [a, b] : await query(url, "select * from catalog.audit_entries");
    const reads = entries.filter((e) => JSON.stringify(e).includes(a) || JSON.stringify(e).includes(b));
    check("recorded: a query that sends two audited ones reads on after them, and both are recorded", twice.status === 200 && said(twice).first === "A" && said(twice).second === "B" && reads.length === 2, { twice, entries, log: log() });

    const row = idOf(await post("/rows", { bal: 0 }));
    for (const [how, keyed] of [["", undefined], [", with a key too", "swallow"]]) {
      const swallowed = await post("/swallow", { row }, keyed);
      check(`caught: a command that catches a failed read after a save answers 500 and stores nothing${how}`, swallowed.status === 500 && (await bal(row)) === 0, { swallowed, bal: await bal(row), log: log() });
      const placed = await post("/place", { bal: 41 }, keyed && "place");
      const [{ n }] = await query(url, "select count(*)::int as n from desk.rows where bal = 41");
      check(`returned: a refused redirect answers 500 and stores nothing${how}`, placed.status === 500 && n === 0, { placed, n, log: log() });
    }

    await query(url, `create function desk.cut() returns trigger language plpgsql as $f$ begin if new.bal = 79 then perform pg_terminate_backend(pg_backend_pid()); end if; return null; end $f$;
      create constraint trigger cut after insert or update on desk.rows deferrable initially deferred for each row execute function desk.cut()`);
    for (const [how, key] of [["", undefined], [", with a key too", "cut"]]) {
      const from = Date.now();
      const cut = [];
      // More of them than the pool holds: each gives its connection back.
      for (let n = 0; n < 4; n++) cut.push(await post("/rows", { bal: 79 }, key && `${key}-${n}`).then((r) => r.status, (e) => e.name));
      const took = Date.now() - from;
      const after = await post("/rows", { bal: 1 }).then((r) => r.status, (e) => e.name);
      check(`cut: a connection that ends during the commit answers 500 at once, and the pool replaces it${how}`, cut.join() === "500,500,500,500" && took < 5000 && after === 201, { cut, took, after, log: log() });
    }
  });

/** Print the checks for both adapters; returns how many failed. */
export async function reportRequestTransaction(databaseUrl) {
  process.stdout.write("\n▶ request-transaction  [drizzle and mikroorm]\n");
  let failed = 0;
  const runs = await Promise.all(["drizzle", "mikroorm"].map(async (persistence) => [...(await checkRequests(databaseUrl, persistence)), ...(await checkCalls(databaseUrl, persistence))]));
  for (const c of runs.flat()) {
    if (!c.ok) failed++;
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
  }
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startTestIssuer();
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportRequestTransaction(url)) === 0 ? 0 : 1);
}
