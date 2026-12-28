// What one transaction per request keeps (docs/decisions/D-REQUEST-TX.md), booted on a real
// Postgres with each node persistence adapter:
//
//   moved     a row that leaves its tenant between a request's load and its write is not
//             written: 409, and the row stays as the other tenant has it.  However it is
//             stored (a row, with its parts embedded, a document), with a version and
//             without, on a change and on a delete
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
    }
  }
  api BankApi has routes(of: Bank) {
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
language Domain { term Org { plural: Orgs } ${FORMS.map((name) => `term ${name} { plural: ${name}s }`).join(" ")} }
`;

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
