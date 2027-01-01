// Row-level security on a booted app (`rowSecurity: on`, docs/tenancy.md), on a real
// Postgres and on both node persistence adapters.
//
// The app runs with its tenant filters taken out of the generated reads, so what keeps two
// tenants apart here is the database alone: a statement that ran as the wrong caller answers
// another tenant's rows, or none.
//
//   request   each caller reads and changes the rows of its own tenant
//   keyed     a request with an idempotency key answers once, in its tenant
//   listener  a durable event's listener, run by the relay, writes in the tenant of its event
//   block     `with currentTenant = x` writes in x, and the caller reads on in its own
//   across    an `ignoring tenantOwned` read answers every tenant's rows
//   timer     a timer's listener works in each tenant in turn
//   uploads   the cleanup deletes an unheld upload of any tenant, and keeps a held one
//   pool      nothing of it stays on the one pooled connection
//
//   DATABASE_URL=… node row-seats.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { execFile } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bearer, startTestIssuer } from "../support/bearer.mjs";
import { booted, query } from "./keyed-isolation.mjs";
import { reportChecks } from "./mikro-app.mjs";

const execute = promisify(execFile);

const A = "a0000000-0000-4000-8000-000000000001";
const B = "a0000000-0000-4000-8000-000000000002";

const SOURCE = `
system Seats {
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Directory has handlers {
      aggregate Org is optimisticallyConcurrent { name: string }
      seed default raw {
        Org { id: "${A}", name: "Acme" }
        Org { id: "${B}", name: "Globex" }
      }
      event Ticked { at: datetime }
      criterion Every of Org = this.name != ""
      workflow sweep {
        on(e: Ticked) {
          let every = Org.all(Every)
          for o in every { with currentTenant = o.id { send Work.AddNote { text: "swept " + o.name } } }
        }
      }
    }
    context Work has handlers, multitenancy {
      aggregate Note is optimisticallyConcurrent has crud(updateOnly: true) {
        text: string
        contains marks: Mark[]
        entity Mark { word: string }
        create(text: string) {
          text := text
          emit Noted { text: text }
        }
      }
      aggregate Paper is optimisticallyConcurrent { scan: File  create(scan: File) { scan := scan } }
      aggregate Echo is optimisticallyConcurrent { text: string  create(text: string) { text := text } }
      event Noted { text: string }
      channel Hearing { carries: Noted  delivery: queue  retention: work }
      workflow echoes {
        on(e: Noted) { send AddEcho { text: e.text } }
      }
      command AddEcho { text: string }
      commandHandler AddEchoHandler(cmd: AddEcho) { let x = Echo.create(text: cmd.text) }
      published command AddNote { text: string }
      commandHandler AddNoteHandler(cmd: AddNote) { let n = Note.create(text: cmd.text) }
      command NoteIn { org: string, text: string }
      commandHandler NoteInHandler(cmd: NoteIn): int {
        with currentTenant = cmd.org { let n = Note.create(text: cmd.text) }
        let own = Note.all(AnyNote())
        return own.count
      }
      criterion AnyNote() of Note = this.text != ""
      query Everywhere { }
      queryHandler Everywhere(q: Everywhere): int {
        let all = Note.all(AnyNote()) ignoring tenantOwned
        return all.count
      }
    }
  }
  api CoreApi has routes(of: Core) {
    route POST "/notes_in" send Work.NoteIn
    route GET "/everywhere" send Work.Everywhere
  }
  storage primary { type: postgres }
  resource directoryState { for: Directory, kind: state, use: primary }
  resource workState { for: Work, kind: state, use: primary, rowSecurity: on }
  storage disk { type: localDisk }
  resource scans { for: Work, kind: objectStore, use: disk }
  timerSource tick { for: Ticked, every: 5s }
  deployable d {
    platform: __PLATFORM__  contexts: [Directory, Work]
    resources: [directoryState, workState, scans]  serves: CoreApi  port: 4000
    auth: required  tenant: user.tenantId
  }
}
language Domain {
  term Org { plural: Orgs }
  term Note { plural: Notes }
  term Echo { plural: Echoes }
  term Mark { plural: Marks }
  term Paper { plural: Papers }
}
`;

/** One look of the upload cleanup, which the server takes at its start and every hour. */
const LOOK = {
  drizzle: `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
const db = drizzle(new pg.Pool({ connectionString: process.env.DATABASE_URL }));`,
  mikroorm: `
import { MikroORM } from "@mikro-orm/postgresql";
import config from "./mikro-orm.config";
const db = (await MikroORM.init(config)).em;`,
};
const LOOK_BODY = `
import { cleanUploads } from "./host/upload-cleanup";
await cleanUploads(db as never).then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
`;

/** Takes the tenant filter out of every read of the app at `dir`: what a query that forgot
 *  it would do. */
function forgetFilters(dir, persistence) {
  const [file, find, put] =
    persistence === "mikroorm"
      ? [join(dir, "host/entities.ts"), /\(\{ \w+: filterUser\(em\)\.operatingTenant \}\)/g, "({})"]
      : [join(dir, "work/read-scopes.ts"), /eq\(schema\.\w+\.\w+, whose\(use\)\.operatingTenant\)/g, "undefined"];
  const source = readFileSync(file, "utf8");
  const without = source.replace(find, put);
  if (without === source) throw new Error(`no tenant filter found in ${file}: ${readdirSync(dir).join(" ")}`);
  writeFileSync(file, without);
}

const run = (databaseUrl, persistence) => {
  let app;
  const write = (dir) => {
    app = dir;
    forgetFilters(dir, persistence);
    writeFileSync(join(dir, "look.ts"), LOOK[persistence] + LOOK_BODY);
  };
  return booted(databaseUrl, persistence, SOURCE, { dir: "d", name: "row_seats", ownRole: true, pool: 1, write }, async ({ url, env, check, log }) => {
    const call = async (tenantId, method, path, body, key) => {
      const res = await fetch(`http://127.0.0.1:${env.PORT}/api${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          authorization: bearer({ id: tenantId === A ? "ann" : "bob", tenantId, role: "clerk" }),
          ...(key ? { "idempotency-key": key } : {}),
        },
        signal: AbortSignal.timeout(20_000),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      return { status: res.status, body: text === "" ? undefined : JSON.parse(text) };
    };
    const texts = async (tenantId, path) => (await call(tenantId, "GET", path)).body.items.map((n) => n.text).filter((t) => !t.startsWith("swept")).sort().join();
    const until = async (ask) => {
      for (let i = 0; i < 100; i++) {
        if (await ask()) return true;
        await new Promise((r) => setTimeout(r, 200));
      }
      return false;
    };
    // What a statement finds that runs on the connection itself, in no transaction of a
    // `work`: the timers' own.
    await query(url, `create table public.seen (role text, tenant text);
      grant insert on public.seen to public;
      create function public.see() returns trigger language plpgsql as $f$ begin
        insert into public.seen values (current_user, current_setting('loom.tenant', true)); return new; end $f$;
      create trigger see before insert or update on d.__timer for each row execute function public.see()`);

    const made = await call(A, "POST", "/notes", { text: "acme" });
    await call(B, "POST", "/notes", { text: "globex" });
    check("request: each caller lists its own tenant's rows", (await texts(A, "/notes")) === "acme" && (await texts(B, "/notes")) === "globex", { made, log: log() });
    const foreign = [await call(B, "GET", `/notes/${made.body.id}`), await call(B, "POST", `/notes/${made.body.id}/update`, { text: "taken" })].map((r) => r.status);
    check("request: another tenant's row is not there, read or written", foreign.join() === "404,404", foreign);
    const own = await call(A, "POST", `/notes/${made.body.id}/update`, { text: "acme 2" });
    check("request: an own row is changed", own.status < 300 && (await texts(A, "/notes")) === "acme 2", { own, log: log() });

    const keyed = [await call(A, "POST", "/notes", { text: "keyed" }, "k1"), await call(A, "POST", "/notes", { text: "keyed" }, "k1")];
    check("keyed: the repeat answers the first answer and stores nothing", keyed[0].status === 201 && keyed[0].body.id === keyed[1].body?.id && (await texts(A, "/notes")) === "acme 2,keyed", { keyed, log: log() });

    const heard = await until(async () => (await texts(A, "/echoes")) === "acme,keyed" && (await texts(B, "/echoes")) === "globex");
    check("listener: the relay's listener writes in the tenant of its event", heard, { a: await texts(A, "/echoes"), b: await texts(B, "/echoes"), log: log() });

    const inside = await call(A, "POST", "/notes_in", { org: B, text: "from acme" });
    check("block: it writes in its tenant, and the caller reads on in its own", inside.status < 300 && (await texts(B, "/notes")) === "from acme,globex" && (await texts(A, "/notes")) === "acme 2,keyed", { inside, log: log() });
    const [{ n }] = await query(url, `select count(*)::int as n from work.notes where tenant_id = '${A}'`);
    check("block: what it read after the block is its own tenant's", Math.abs(inside.body - n) <= 1, { inside, n });

    const swept = async (t) => (await call(t, "GET", "/notes")).body.items.map((x) => x.text).filter((x) => x.startsWith("swept"));
    const timed = await until(async () => (await swept(A)).length > 0 && (await swept(B)).length > 0);
    const [a, b] = [new Set(await swept(A)), new Set(await swept(B))];
    check("timer: its listener works in each tenant in turn", timed && [...a].join() === "swept Acme" && [...b].join() === "swept Globex", { a: [...a], b: [...b], log: log() });

    const all = await call(A, "GET", "/everywhere");
    const [{ total }] = await query(url, "select count(*)::int as total from work.notes");
    check("across: an `ignoring tenantOwned` read answers every tenant's rows", all.status === 200 && all.body >= total - 2 && total > n, { all, total });

    const upload = async (tenantId) => {
      const form = new FormData();
      form.set("file", new Blob(["bytes"], { type: "text/plain" }), "a.txt");
      const res = await fetch(`http://127.0.0.1:${env.PORT}/api/files`, {
        method: "POST",
        headers: { authorization: bearer({ id: tenantId === A ? "ann" : "bob", tenantId, role: "clerk" }) },
        body: form,
      });
      return res.json();
    };
    const files = [await upload(A), await upload(A), await upload(B)];
    const paper = await call(A, "POST", "/papers", { scan: files[0] });
    // Each look counts an upload's age, and the time since the look before it.
    for (let i = 0; i < 2; i++) {
      await query(url, "update d.__upload set uploaded_at = now() - interval '9 days', unheld_at = unheld_at - interval '9 hours'");
      await execute("npx", ["tsx", "look.ts"], { cwd: app, env, timeout: 60_000 });
    }
    const kept = (await query(url, "select key from d.__upload")).map((r) => r.key);
    check("uploads: the cleanup deletes an unheld one of any tenant, and keeps a held one", paper.status === 201 && kept.join() === files[0].key, { paper, files, kept, log: log() });

    const [{ login }] = await query(env.DATABASE_URL, "select session_user as login");
    const left = await until(async () => (await query(url, "select 1 from public.seen")).length > 3);
    const seen = await query(url, "select distinct role, coalesce(tenant, '') as tenant from public.seen");
    check("pool: no role and no tenant stays on the connection", left && seen.length === 1 && seen[0].role === login && seen[0].tenant === "", { seen, left });
    const refused = log(1_000_000).split("\n").filter((l) => l.includes("row_security_refused"));
    check("log: the policies refused nothing", refused.length === 0, refused.slice(0, 3));
  });
};

/** The checks on both adapters, over the Postgres at `databaseUrl`. */
export async function runRowSeatChecks(databaseUrl) {
  return (await Promise.all(["drizzle", "mikroorm"].map((p) => run(databaseUrl, p)))).flat();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  const issuer = await startTestIssuer();
  const ok = reportChecks(await runRowSeatChecks(url));
  await issuer?.close?.();
  process.exit(ok ? 0 : 1);
}
