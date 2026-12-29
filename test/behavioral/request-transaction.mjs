// What one transaction per request keeps (docs/decisions/D-REQUEST-TX.md), booted on a real
// Postgres with each node persistence adapter:
//
//   moved     a row that leaves its tenant between a request's load and its write is not
//             written: 409, and the row stays as the other tenant has it.  However it is
//             stored (a row, with its parts embedded, a document, with rows below it), with
//             a version and without, on a change and on a delete.  The rows below it stay
//             too: a removed, a changed and a new one, of a part, a list and a reference
//   snapshot  a list's total and its rows agree while other requests insert
//
//   DATABASE_URL=… node request-transaction.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { pathToFileURL } from "node:url";
import pg from "pg";
import { startTestIssuer } from "../support/bearer.mjs";
import { booted, idOf, query } from "./keyed-isolation.mjs";

const HOME = "11111111-1111-4111-8111-111111111111";
const AWAY = "22222222-2222-4222-8222-222222222222";

const FORMS = ["Row", "Emb", "Doc", "Ver"];
const MODEL = `
system RequestTransaction {
  user { id: string  tenantId: string }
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

/** Runs `request` while another transaction holds the row and has moved it to AWAY; that
 *  one commits once the request waits for the row. */
async function whileMoved(url, table, id, request) {
  const other = new pg.Client({ connectionString: url });
  await other.connect();
  try {
    await other.query("begin");
    const doc = table.endsWith("docs");
    await other.query(
      doc
        ? `update ${table} set data = jsonb_set(data, '{tenantId}', to_jsonb('${AWAY}'::text)) where id = '${id}'`
        : `update ${table} set tenant_id = '${AWAY}' where id = '${id}'`,
    );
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
        const [row] = await query(url, form === "Doc" ? `select data->>'bal' as bal, data->>'tenantId' as tenant from ${table} where id = '${id}'` : `select bal::text, tenant_id::text as tenant from ${table} where id = '${id}'`);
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
      await query(url, `update ledger.trees set tenant_id = '${HOME}' where id = $1`, [id]);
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

/** Print the checks for both adapters; returns how many failed. */
export async function reportRequestTransaction(databaseUrl) {
  process.stdout.write("\n▶ request-transaction  [drizzle and mikroorm]\n");
  let failed = 0;
  const runs = await Promise.all(["drizzle", "mikroorm"].map((persistence) => checkRequests(databaseUrl, persistence)));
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
