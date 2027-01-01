// Rows shared beyond their tenant under `rowSecurity: on` (docs/tenancy.md), on a real
// Postgres and on both node persistence adapters.
//
//   app       what the filters let a grantee do, the policies let through: reading and
//             changing a shared row, the rows below it, its file and its history
//   database  a statement with no filter at all, on the app's login: a grantee's tenant
//             reaches the rows shared with it and no others, and writes only those of a
//             write share
//
//   DATABASE_URL=… node row-shares.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { pathToFileURL } from "node:url";
import pg from "pg";
import { bearer, startTestIssuer } from "../support/bearer.mjs";
import { booted, query } from "./keyed-isolation.mjs";
import { reportChecks } from "./mikro-app.mjs";

const A = "a0000000-0000-4000-8000-000000000001";
const B = "a0000000-0000-4000-8000-000000000002";
const C = "a0000000-0000-4000-8000-000000000003";

export const SOURCE = `
system Shares {
  user { id: string  tenantId: Org id  role: string }
  roles { clerk }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Directory has handlers {
      aggregate Org is optimisticallyConcurrent { name: string }
      seed default raw {
        Org { id: "${A}", name: "Acme" }
        Org { id: "${B}", name: "Globex" }
        Org { id: "${C}", name: "Initech" }
      }
    }
    context Work has handlers, multitenancy {
      aggregate Tag is optimisticallyConcurrent has crud { word: string }
      aggregate Doc is changeAudited, readAudited, optimisticallyConcurrent has crud(updateOnly: true) {
        title: string provenanced
        words: string[]
        tags: Tag id[]
        scan: File?
        contains lines: Line[]
        entity Line { text: string  contains notes: Note[] }
        entity Note { text: string }
        create(title: string, scan: File?) {
          title := title
          scan := scan
        }
        operation extend(text: string) {
          title := title + "!"
          words += text
          lines += Line { text: text, notes: [Note { text: text }] }
          emit Extended { doc: id, text: text }
        }
        destroy { }
      }
      aggregate DocShare is optimisticallyConcurrent has crud(updateOnly: true) {
        doc: Doc id
        grantee: Directory.Org id
        write: bool
        create(doc: Doc id, grantee: Directory.Org id, write: bool) requires exists Doc for write as d where d.id == doc {
          doc := doc
          grantee := grantee
          write := write
        }
        destroy { }
      }
      event Extended { doc: Doc id, text: string }
      projection Extensions key: doc {
        doc: Doc id
        times: int
        on(e: Extended) { times := times + 1 }
      }
      policy { read AuditEntry requires currentUser.role == clerk }
      policy {
        allow on DocShare as s where s.grantee == currentTenant
        allow on Doc as d where exists DocShare as s where s.doc == d.id and s.tenant == d.tenant and s.grantee == currentTenant
        allow write on Doc as d where exists DocShare as s where s.doc == d.id and s.tenant == d.tenant and s.grantee == currentTenant and s.write
      }
    }
  }
  api A has routes(of: Core) { }
  storage primary { type: postgres }
  storage disk { type: localDisk }
  resource ds { for: Directory, kind: state, use: primary }
  resource ws { for: Work, kind: state, use: primary, rowSecurity: on }
  resource scans { for: Work, kind: objectStore, use: disk }
  deployable d { platform: __PLATFORM__  contexts: [Directory, Work]  resources: [ds, ws, scans]  serves: A  port: 4000  auth: required  tenant: user.tenantId }
}
language Domain {
  term Org { plural: Orgs }
  term Tag { plural: Tags }
  term Doc { plural: Docs }
  term DocShare { plural: DocShares }
  term Line { plural: Lines }
  term Note { plural: Notes }
}
`;

/** What `text` answers, statement by statement. */
async function results(url, text) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await client.query(text);
  } finally {
    await client.end();
  }
}

/** The recorders of reads are rendered on drizzle alone. */
export const sourceOf = (persistence) =>
  persistence === "drizzle"
    ? SOURCE
    : SOURCE.replace("changeAudited, readAudited, ", "").replace(/.*read AuditEntry requires.*\n/, "");

/** How many rows of the four docs of A, and of what belongs to them, A, B and C see. */
const SEEN = { docs: "4,3,1", lines: "5,4,1", notes: "5,4,1", doc_shares: "4,3,1", tags: "1,0,0" };

const run = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, sourceOf(persistence), { dir: "d", name: "row_shares", ownRole: true }, async ({ url, env, check, log }) => {
    const as = (tenantId) => ({ authorization: bearer({ id: `of ${tenantId}`, tenantId, role: "clerk" }) });
    const call = async (tenantId, method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${env.PORT}/api${path}`, {
        method,
        headers: { "content-type": "application/json", ...as(tenantId) },
        signal: AbortSignal.timeout(20_000),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      return { status: res.status, body: text === "" ? undefined : JSON.parse(text) };
    };
    /** `statement` on the app's login, as a store call of `tenantId` runs: no filter of its own. */
    const bare = async (tenantId, statement) => {
      try {
        // The statements of one text run in one transaction.
        const [, { rows }] = await results(env.DATABASE_URL, `select set_config('loom.tenant', '${tenantId}', true); ${statement}`);
        return rows;
      } catch (error) {
        return error.code ?? String(error);
      }
    };

    const form = new FormData();
    form.set("file", new Blob(["bytes"], { type: "text/plain" }), "a.txt");
    const scan = await (await fetch(`http://127.0.0.1:${env.PORT}/api/files`, { method: "POST", headers: as(A), body: form })).json();
    const tag = await call(A, "POST", "/tags", { word: "red" });
    const doc = async (title, grants) => {
      const made = await call(A, "POST", "/docs", { title, scan });
      await call(A, "POST", `/docs/${made.body.id}/extend`, { text: "one" });
      for (const [grantee, write] of grants) await call(A, "POST", "/doc_shares", { doc: made.body.id, grantee, write });
      return made.body.id;
    };
    const [read, written, kept] = [await doc("read", [[B, false]]), await doc("written", [[B, true]]), await doc("kept", [[C, true]])];
    await query(url, `insert into work.doc_tags select tenant_id, id, '${tag.body.id}' from work.docs`).catch((e) => check("setup: the tags", false, String(e)));

    const listed = await call(B, "GET", "/docs");
    check("app: a grantee lists the rows shared with it", listed.body?.items?.map((d) => d.id).sort().join() === [read, written].sort().join(), { listed, log: log() });
    const one = await call(B, "GET", `/docs/${read}`);
    check("app: with the rows below them", one.body?.lines?.[0]?.notes?.[0]?.text === "one" && one.body?.tags?.length === 1, { one, log: log() });
    const shares = await call(B, "GET", "/doc_shares");
    check("app: and the shares addressed to it", shares.body?.items?.length === 2, shares);
    const file = one.body?.scan?.url ? await fetch(new URL(one.body.scan.url, `http://127.0.0.1:${env.PORT}`), { headers: as(B) }) : { status: "no url" };
    check("app: the file of a shared row is answered", file.status === 200, { status: file.status, scan: one.body?.scan });
    if (persistence === "drizzle") {
      const history = [await call(A, "GET", `/docs/${read}/history`), await call(B, "GET", `/docs/${read}/history`)];
      check("app: and its history, as its own tenant reads it", history.every((h) => h.status === 200 && h.body?.items?.length === 2), history.map((h) => [h.status, h.body?.items?.map((i) => [i.action, i.actor?.id]) ?? h.body]));
    }

    const refused = await call(B, "POST", `/docs/${read}/extend`, { text: "two" });
    const extended = await call(B, "POST", `/docs/${written}/extend`, { text: "two" });
    const after = await call(A, "GET", `/docs/${written}`);
    check("app: a read share does not open the row to writes", refused.status === 404, refused);
    check("app: a write share does, parts included", extended.status < 300 && after.body?.lines?.length === 2, { extended, after, log: log() });
    let folded;
    for (let i = 0; i < 50 && folded?.body?.times !== 2; i++) {
      await new Promise((r) => setTimeout(r, 200));
      folded = await call(A, "GET", `/projections/extensions/${written}`);
    }
    check("app: what it raised folds in the row's tenant", folded.body?.times === 2, folded);
    if (persistence === "drizzle") {
      const audited = await query(url, `select distinct tenant_id as t from work.audit_entries where target_id = '${written}'`);
      check("app: the record of it is the row's tenant's", audited.length === 1 && audited[0].t === A, audited);
    }

    const count = async (tenantId, table) => {
      const answer = await bare(tenantId, `select id::text as id from work.${table}`);
      return Array.isArray(answer) ? answer.length : answer;
    };
    const rest = await doc("rest", [[B, true]]);
    const sees = {};
    for (const table of ["docs", "lines", "notes", "doc_shares", "tags"]) sees[table] = [await count(A, table), await count(B, table), await count(C, table)].join();
    check("database: each tenant sees its own rows and those shared with it", JSON.stringify(sees) === JSON.stringify(SEEN), sees);
    const changed = async (tenantId, id, statement) => {
      const before = JSON.stringify(await query(url, `select d.*, (select count(*) from work.lines l where l.doc_id = d.id) as n from work.docs d where id = '${id}'`));
      const answer = await bare(tenantId, statement);
      return [before !== JSON.stringify(await query(url, `select d.*, (select count(*) from work.lines l where l.doc_id = d.id) as n from work.docs d where id = '${id}'`)), answer];
    };
    const writes = {};
    for (const [name, id] of [["read", read], ["write", rest], ["none", kept]])
      for (const [what, statement] of [
        ["update", `update work.docs set title = title || '?' where id = '${id}'`],
        ["parts", `delete from work.lines where doc_id = '${id}'`],
        ["delete", `delete from work.docs where id = '${id}' and not exists (select from work.doc_shares s where s.doc_id = '${id}')`],
      ]) writes[`${name} ${what}`] = (await changed(B, id, statement))[0];
    check(
      "database: and writes only those of a write share",
      JSON.stringify(writes) === JSON.stringify({ "read update": false, "read parts": false, "read delete": false, "write update": true, "write parts": true, "write delete": false, "none update": false, "none parts": false, "none delete": false }),
      writes,
    );
    const logged = log(1_000_000).split("\n").filter((l) => l.includes("row_security_refused"));
    check("log: the policies refused nothing the app asked for", logged.length === 0, logged.slice(0, 3));
  });

/** The checks on both adapters, over the Postgres at `databaseUrl`. */
export async function runRowShareChecks(databaseUrl) {
  return (await Promise.all(["drizzle", "mikroorm"].map((p) => run(databaseUrl, p)))).flat();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  const issuer = await startTestIssuer();
  const ok = reportChecks(await runRowShareChecks(url));
  await issuer?.close?.();
  process.exit(ok ? 0 : 1);
}
