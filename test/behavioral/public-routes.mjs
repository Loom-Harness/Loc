// Who a `requires true` route takes its caller for, checked on the generated node
// code of `public-routes.ddd` against PGlite (docs/auth.md → "Routes answered
// without sign-in").
//
//   nobody      no credential: the caller is nobody
//   member      a verified member is known: the body, the mask, the stamp and the
//               tenant of a raised event read them
//   projection  a public projection, folded or read off the rows, answers nobody with
//               its masked fields empty
//   not theirs  a verified caller who is no member of the tenant they name, whose
//               tenant is closed, or who only the registry rung would let in, is
//               nobody: no role, no tenant, no access record, no write in a tenant
//   refused     a credential that does not verify answers 401, one that cannot be
//               checked 503; the sign-in routes and the probes never look at it
//   cookie      a page of another origin may not write with the session cookie
//   caches      an answer varies by credential, and a known caller's is not stored
//   neighbours  a closed route under a public route's path stays closed
//
//   node public-routes.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { registerUserVerifier } from ${J(join(deplDir, "platform/auth/verifier.ts"))};
import { providerUnavailable } from ${J(join(deplDir, "platform/auth/provider.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const A1 = "a0000000-0000-4000-8000-000000000001";
const A2 = "a0000000-0000-4000-8000-000000000002";
const claims = (id, tenantId) => ({ id, tenantId, permissions: [] });
const header = (who) => ({ authorization: bearer(who) });

export async function run() {
  const pglite = new PGlite();
  let booted;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db, { infra: "in-process" });
    const send = async (method, path, headers = {}, body) => {
      const r = await booted.app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      }));
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: r.status, headers: Object.fromEntries(r.headers), cookies: r.headers.getSetCookie(), text, body: json };
    };
    const get = (path, headers) => send("GET", path, headers);
    const q = async (sql) => (await pglite.query(sql)).rows;

    const ann = header(claims("ann", A1));
    const eve = header(claims("eve", A1));
    const sam = header(claims("sam", A2));
    const HELLO = "/api/hello?greeting=stranger";
    const hello = async (headers) => { const r = await get(HELLO, headers); return r.status + " " + r.body?.text; };

    const made = await send("POST", "/api/notices", {}, { title: "by nobody", phone: "555" });
    const row = made.body?.id;
    check("setup: nobody creates a public row", made.status === 201, made);
    const phone = async (headers) => (await get("/api/notices/" + row, headers)).body?.phone ?? null;

    // ---- nobody, a member, and callers the tenant is not theirs ---------------
    check("nobody: the body reads no caller, and the masked field is redacted",
      (await hello({})) === "200 stranger" && (await phone({})) === null, [await hello({}), await phone({})]);
    check("member: the body knows the caller, and the mask is judged for them",
      (await hello(ann)) === "200 ann" && (await phone(ann)) === "555", [await hello(ann), await phone(ann)]);
    check("no member: a caller with a valid token and no membership is nobody, on the mask's negative test too",
      (await hello(eve)) === "200 stranger" && (await phone(eve)) === null, [await hello(eve), await phone(eve)]);
    const see = await send("POST", "/api/notices/" + row + "/see", {}, {});
    let folded;
    for (let i = 0; i < 200; i++) {
      folded = await get("/api/projections/sightings/" + row, ann);
      if (folded.status === 200) break;
      await sleep(25);
    }
    const foldedList = await get("/api/projections/sightings", {});
    const foldedRow = await get("/api/projections/sightings/" + row, {});
    const listed = (r) => (Array.isArray(r.body) ? r.body : (r.body?.items ?? []));
    check("projection: a folded one answers nobody, its masked field empty, and a member in full",
      see.status < 300 && folded.body?.seen === 1 &&
        foldedRow.status === 200 && foldedRow.body.title === "by nobody" && foldedRow.body.seen === null &&
        foldedList.status === 200 && listed(foldedList)[0]?.seen === null,
      { see, folded, foldedRow, foldedList });
    const book = async (headers) => { const r = await get("/api/projections/phone_book", headers); return { status: r.status, row: listed(r)[0], text: r.text }; };
    const [openBook, annBook] = [await book({}), await book(ann)];
    check("projection: so does one read off the rows",
      openBook.status === 200 && openBook.row?.title === "by nobody" && openBook.row?.phone === null && annBook.row?.phone === "555",
      { openBook, annBook });
    const away = { ...ann, "x-tenant-context": A2 };
    check("tenant header: a member who names a tenant that is not theirs is nobody",
      (await hello(away)) === "200 stranger", await hello(away));
    const support = { ...sam, "x-tenant-context": A1, "x-access-reason": "ticket-42" };
    const entered = await hello(support);
    const records = (await q("select count(*)::int as n from town.access_records"))[0].n;
    check("registry rung: a caller it would let in is nobody here, and no access is recorded",
      entered === "200 stranger" && records === 0, { entered, records });

    // ---- a route whose path fits an exempt one ----------------------------------
    // Either route may answer the shared path; the exemption is the feed's alone.
    const FEED = "/api/me/memberships";
    const part = async (path, headers) => { const r = await get(path, headers); return { status: r.status, reached: /^part /.test(r.body?.text ?? "") }; };
    const [annPart, evePart, eveFeed] = [await part("/api/me/profile", ann), await part("/api/me/profile", eve), await part(FEED, eve)];
    check("exempt path: a route that fits it does not answer a caller who is no member",
      annPart.reached && evePart.status === 403 && !eveFeed.reached, { annPart, evePart, eveFeed });

    // ---- the event's tenant ----------------------------------------------------
    const tasks = async () => (await q("select title, tenant_id from town.tasks order by title")).map((t) => t.title + "@" + t.tenant_id);
    const flag = async (headers, title) => {
      const n = await send("POST", "/api/notices", headers, { title, phone: null });
      const f = await send("POST", "/api/notices/" + n.body?.id + "/flag", headers, {});
      return f.status;
    };
    const flagged = [await flag({}, "n-nobody"), await flag(eve, "n-eve"), await flag(ann, "n-ann")];
    for (let i = 0; i < 200 && !(await tasks()).some((t) => t.startsWith("n-ann")); i++) await sleep(25);
    await sleep(300);
    const inTenants = (await tasks()).filter((t) => t.includes(A1) || t.includes(A2));
    check("event: a member's reaches their own tenant; nobody's and a non-member's reach none",
      inTenants.join() === "n-ann@" + A1, { flagged, tasks: await tasks() });
    const by = await q("select title, created_by from town.notices where title in ('n-ann', 'n-eve') order by title");
    check("stamp: the row says who wrote it, and a non-member's does not name them",
      by[0]?.created_by === "ann" && by[1]?.created_by !== "eve", by);

    // ---- a stored answer --------------------------------------------------------
    const keyed = (headers) => send("POST", "/api/notices", { ...headers, "idempotency-key": "one-key" }, { title: "keyed", phone: null });
    const first = await keyed(ann);
    const other = await keyed({});
    check("replay: nobody is not given the answer a member's request stored",
      first.status === 201 && !other.text.includes(first.body?.id), { first: first.status, other });

    // ---- what a caller sends ------------------------------------------------------
    const forged = await get(HELLO, { authorization: "Bearer not.a.token" });
    check("a token nobody signed is refused, not read as nobody", forged.status === 401, forged);
    const hook = await send("POST", "/api/hook", { authorization: "Bearer not.a.token", "x-source": "shop", "content-type": "application/octet-stream" }, "raw");
    check("webhook: a route that takes the raw body does not judge the sender's credential", hook.status === 200, hook);
    const traced = await get("/api/traced", { ...ann, "x-trace": "t-1" });
    check("a route that binds another header still knows its caller", traced.body?.text === "ann", traced);

    // ---- a counted route -------------------------------------------------------------
    const limited = async (name, headers) => (await get("/api/limited?name=" + name, headers)).status;
    const counted = [
      await limited("x", {}), await limited("x", {}), await limited("y", {}), await limited("z", eve),
      await limited("ann", {}), await limited("a", ann), await limited("b", ann),
    ];
    check("rate limit: nobody is counted by the name they send, apart from the member of that id",
      counted.join() === "200,429,200,200,200,200,429", counted);

    // ---- caches -------------------------------------------------------------------
    const forNobody = await get(HELLO);
    const forAnn = await get(HELLO, ann);
    const varies = (r) => /authorization/i.test(r.headers.vary ?? "") && /cookie/i.test(r.headers.vary ?? "");
    check("caches: both answers vary by credential, and the known caller's is private and not stored",
      varies(forNobody) && varies(forAnn) && forAnn.headers["cache-control"] === "private, no-store" && !forNobody.headers["cache-control"],
      { forNobody: forNobody.headers, forAnn: forAnn.headers });

    // ---- a closed tenant ------------------------------------------------------------
    await pglite.query("update town.orgs set is_deleted = true where id = '" + A1 + "'");
    const shut = await hello(ann);
    await flag(ann, "z-closed");
    await sleep(300);
    check("closed tenant: its member is nobody here, and nothing is written in it",
      shut === "200 stranger" && !(await tasks()).some((t) => t === "z-closed@" + A1), { shut, tasks: await tasks() });
    const [shutPart, shutFeed] = [await part("/api/me/profile", ann), await part(FEED, ann)];
    check("exempt path: nor a member whose tenant is closed", shutPart.status === 403 && !shutFeed.reached, { shutPart, shutFeed });
    await pglite.query("update town.orgs set is_deleted = false where id = '" + A1 + "'");

    // ---- a token --------------------------------------------------------------------
    registerUserVerifier(async (req) => {
      const cookie = /(?:^|; )session=([^;]*)/.exec(req.headers.get("cookie") ?? "")?.[1];
      const token = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? cookie;
      if (token === "down") throw providerUnavailable("http://idp.test", new Error("unreachable"));
      return token === "ann" ? { ...claims("ann", A1), email: null, emailVerified: null } : null;
    });
    const token = (t) => ({ authorization: "Bearer " + t });
    check("token: a valid one is known", (await hello(token("ann"))) === "200 ann", await hello(token("ann")));
    const bad = await get(HELLO, token("expired"));
    check("token: one that does not verify answers 401, not as nobody",
      bad.status === 401 && /Bearer/.test(bad.headers["www-authenticate"] ?? ""), bad);
    const near = await get("/api/notices/private");
    const nearAnn = await get("/api/notices/private", token("ann"));
    check("neighbours: a closed route under a public route's path answers nobody 401",
      near.status === 401 && nearAnn.status === 200, { near, nearAnn: nearAnn.status });
    const badCookie = await get(HELLO, { cookie: "session=expired" });
    check("token: so does a dead session cookie", badCookie.status === 401, badCookie);
    const down = await get(HELLO, token("down"));
    check("token: one that cannot be checked answers 503", down.status === 503, down);
    const around = [];
    for (const path of ["/health", "/ready", "/api/auth/logout"]) around.push((await get(path, { cookie: "session=down" })).status);
    const login = (await get("/api/auth/login", { cookie: "session=expired" })).status;
    check("the probes and the sign-in routes never look at it",
      around[0] === 200 && around[1] === 200 && around[2] === 302 && login !== 401, { around, login });
    const renew = (cookie) => send("POST", "/api/auth/refresh", cookie ? { cookie } : {});
    const dead = await renew("session=expired");
    const none = await renew(undefined);
    check("renewal: a session nothing can renew is cleared, and a browser without one is told nothing",
      dead.status === 401 && dead.cookies.some((c) => /^session=;/.test(c)) && none.status === 401 && none.cookies.length === 0,
      { dead: dead.cookies, none: none.cookies });

    // ---- another origin's page --------------------------------------------------------
    const write = (headers) => send("POST", "/api/notices", { cookie: "session=ann", ...headers }, { title: "cross", phone: null });
    const foreign = await write({ origin: "http://evil.test", "sec-fetch-site": "cross-site" });
    const own = await write({ origin: "http://x", "sec-fetch-site": "same-origin" });
    check("cookie: a page of another origin may not write as the signed-in user, the app's own may",
      foreign.status === 403 && own.status === 201, { foreign, own: own.status });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await booted?.stop();
    await sleep(50);
    await pglite.close();
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runPublicRoutesChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-public-routes-"));
  const workDir = join(HERE, ".work", "public-routes");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "public-routes.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runPublicRoutesChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} public-routes checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
