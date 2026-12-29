// History actors on node (docs/tenancy.md → "Who acted, in a tenant's history"),
// checked on the generated code against PGlite.
//
// `history-actors.ddd` audits `Account` and keeps memberships in `Member`.  Six
// actors each change one account of the tenant `A1`; the trail is then read as
// the viewed tenant's callers.  Each check names the rule it rests on:
//
//   member       a member's entry carries the membership's name
//   read time    the name is the membership's CURRENT name, and the audit row
//                holds no name                                 → resolved when read
//   left         a member who left is still named
//   erased       an erased membership names nobody: the stored copy, no name
//   viewed tenant a user's membership in another tenant is not used
//   other home tenant an actor whose home tenant is not the tenant, but who holds a membership there, is a member
//   masked       a caller the reader rule refuses sees the name as null
//   pseudonym    an actor with no membership here, admitted by a crossTenant rule
//                (a switch with a reason) acts with no membership here, and is
//                an opaque id with no role and their access reason; their
//                name, email, raw id and home tenant are nowhere in the response
//                body                                           → HMAC id
//   service      a declared service principal's entry names it `service:<Name>`
//                with its declared role, from the declaration (no membership
//                row), also when the row was loaded ahead of its block; what
//                the caller changed ahead of the block stays the caller's
//   tenant block a row changed ahead of a `with currentTenant` block is written
//                in the caller's tenant first
//   batched      one membership statement per history read, however many actors
//   member switch an active membership in a tenant admits the switch into it,
//                whatever the caller's home tenant; a member needs no reason,
//                leaves no access record and their entries name them as a
//                member; a caller
//                with none there (or one who left) is refused 403
//
// `history-actors-bare.ddd` is a tenancy that binds no membership, so nobody can
// be named:
//
//   bare         another tenant's actor is an opaque id with their access
//                reason, on the history route and in a query handler's answer;
//                the tenant's own actor keeps the stored copy; the other tenant
//                cannot read the trail
//   no key       without HISTORY_PSEUDONYM_KEY the history still answers, that
//                actor's id is null, and the app says so once when it loads
//
// Not a corpus `test e2e`: the pseudonym arm needs the `x-tenant-context` and
// `x-access-reason` headers, which that vocabulary cannot send.
//
//   node history-actors.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

const A1 = "a0000000-0000-4000-8000-000000000001";
const A2 = "a0000000-0000-4000-8000-000000000002";
const B1 = "b0000000-0000-4000-8000-000000000001";
const C1 = "c0000000-0000-4000-8000-000000000001";
const KEY = "history-actors-test-key";

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { createHmac } from "node:crypto";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const A1 = ${J(A1)}, A2 = ${J(A2)}, B1 = ${J(B1)}, C1 = ${J(C1)}, KEY = ${J(KEY)};
const claims = (id, tenantId, email, staff = false) =>
  bearer({ id, tenantId, ...(email ? { email } : {}), staff });

export async function run() {
  process.env.HISTORY_PSEUDONYM_KEY = KEY;
  const pglite = new PGlite();
  let booted;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    // Count the statements that read the membership table.
    let memberReads = 0;
    const counted = (on) => {
      const query = on.query.bind(on);
      on.query = (text, ...rest) => {
        if (typeof text === "string" && text.includes('FROM "people"."members" WHERE "tenant_id"::text')) memberReads++;
        return query(text, ...rest);
      };
      return on;
    };
    counted(pglite);
    // A request reads inside its transaction, on a handle of its own.
    const transaction = pglite.transaction.bind(pglite);
    pglite.transaction = (body) => transaction((tx) => body(counted(tx)));
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db, { infra: "in-process" });
    // The relay stays up: the erasure workflow is a listener, delivered from \`__outbox\`.
    const app = booted.app;
    const send = async (who, method, path, body, headers = {}) => {
      const r = await app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", authorization: who, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      return { status: r.status, text, body: text ? JSON.parse(text) : null };
    };
    const ok = async (who, method, path, body, headers) => {
      const r = await send(who, method, path, body, headers);
      if (r.status >= 300) throw new Error(method + " " + path + " → " + r.status + " " + r.text);
      return r.body;
    };
    const q = async (sql) => (await pglite.query(sql)).rows;
    const until = async (pred, ms = 20000) => {
      const end = Date.now() + ms;
      for (;;) {
        if (await pred()) return true;
        if (Date.now() > end) return false;
        await sleep(25);
      }
    };

    const admin = claims("admin-a", A1, "admin@a1.test");
    const carol = claims("carol", A1, "carol@a1.test");
    const dana = claims("dana", A1, "dana@a1.test");
    const erin = claims("erin", A1, "erin@a1.test");
    const kim = claims("kim", A2, "kim@a2.test", true);
    const sam = claims("support-7f3", B1, "sam.support@b1.test", true);
    const vera = claims("vera", A1); // no email: the profile reader rule refuses her

    // Six actors change one account of A1.
    const acct = (await ok(carol, "POST", "/api/accounts", { label: "one" })).id;
    await ok(dana, "POST", "/api/accounts/" + acct + "/update", { label: "two" });
    await ok(erin, "POST", "/api/accounts/" + acct + "/update", { label: "three" });
    await ok(kim, "POST", "/api/accounts/" + acct + "/update", { label: "four" }, { "x-tenant-context": A1 });
    const noReason = await send(sam, "POST", "/api/accounts/" + acct + "/update", { label: "x" }, { "x-tenant-context": A1 });
    await ok(sam, "POST", "/api/accounts/" + acct + "/update", { label: "five" }, { "x-tenant-context": A1, "x-access-reason": "ticket-42" });
    // Dana leaves; Erin asks to be erased everywhere.
    await ok(dana, "POST", "/api/members/00000000-0000-4000-8000-0000000000a3/leave", {});
    await ok(erin, "POST", "/api/member_erasures", { user: "erin" });
    const erased = await until(async () => (await q("select status from people.members where \\"user\\" = 'erin'")).every((r) => r.status === "erased"));
    check("setup: a switch to another org without a membership needs a reason, and Erin's memberships are erased", noReason.status === 400 && erased, { noReason: noReason.status, erased });

    // The first page holds the whole trail here, so the checks read its entries.
    const history = async (who, account = acct) => {
      const r = await send(who, "GET", "/api/accounts/" + account + "/history");
      return { ...r, body: r.body?.items };
    };
    const by = (r, label) => r.body.find((e) => e.changes.some((c) => c.field === "label" && c.after === label))?.actor;

    memberReads = 0;
    const asAdmin = await history(admin);
    const reads = memberReads;
    check("history reads for the admin", asAdmin.status === 200 && asAdmin.body.length === 5, asAdmin);

    // member
    check("member: a member's entry carries the membership's name",
      by(asAdmin, "one")?.kind === "member" && by(asAdmin, "one")?.name === "Carol Member", by(asAdmin, "one"));
    // left
    check("left: a member who left is still named",
      by(asAdmin, "two")?.kind === "member" && by(asAdmin, "two")?.name === "Dana Left", by(asAdmin, "two"));
    // erased
    const erasedActor = by(asAdmin, "three");
    check("erased: an erased membership names nobody — the stored copy with no name",
      erasedActor?.kind === "unknown" && erasedActor?.id === "erin" && erasedActor?.name === null && !asAdmin.text.includes("Erin Erased"), erasedActor);
    // other home tenant
    check("other home org: an actor whose home org is not the tenant, with a membership here, is a member",
      by(asAdmin, "four")?.kind === "member" && by(asAdmin, "four")?.name === "Kim Kid", by(asAdmin, "four"));
    // viewed tenant
    check("viewed tenant: the name is the membership in the viewed tenant, not the same user's in another",
      !asAdmin.text.includes("Carol Elsewhere"), by(asAdmin, "one"));

    // read time
    await ok(admin, "POST", "/api/members/00000000-0000-4000-8000-0000000000a2/rename", { to: "Carol Renamed" });
    const renamed = await history(admin);
    const auditText = JSON.stringify(await q("select actor::text as actor, before::text as before, after::text as after from people.audit_entries"));
    check("read time: the name is the membership's current one, and no audit row holds a name",
      by(renamed, "one")?.name === "Carol Renamed" && !auditText.includes("Carol") && !auditText.includes("Sam Support") && !auditText.includes("Kim Kid"),
      { actor: by(renamed, "one") });

    // pseudonym
    const pseudo = by(asAdmin, "five");
    const expectId = "actor_" + createHmac("sha256", KEY).update(A1 + "\\u0000" + "support-7f3").digest("hex").slice(0, 24);
    check("pseudonym: an actor admitted by a crossTenant rule, with no membership here, is an opaque id with no role and their access reason",
      pseudo?.kind === "pseudonym" && pseudo.id === expectId && pseudo.role === null && pseudo.reason === "ticket-42" && pseudo.name === null, pseudo);
    const hidden = ["Sam Support", "sam.support", "support-7f3", B1].filter((s) => asAdmin.text.includes(s));
    check("pseudonym: the actor's name, email, raw id and home org are nowhere in the response body", hidden.length === 0, hidden);
    const again = await history(admin);
    check("pseudonym: the id is stable across reads", by(again, "five")?.id === expectId, by(again, "five"));

    // masked
    const asVera = await history(vera);
    check("masked: a caller the reader rule refuses sees the name as null",
      asVera.status === 200 && by(asVera, "one")?.kind === "member" && by(asVera, "one")?.name === null && by(asVera, "four")?.name === null &&
        !asVera.text.includes("Carol") && !asVera.text.includes("Kim Kid") && by(asVera, "five")?.kind === "pseudonym",
      asVera.body?.map((e) => e.actor));

    // service
    const swept = await send(admin, "POST", "/api/sweep-account", { account: acct, label: "swept" });
    const svc = by(await history(admin), "swept");
    check("service: a service principal's entry names it service:<Name> with its declared role",
      swept.status < 300 && svc?.kind === "service" && svc?.name === "service:Janitor" && svc?.role === "janitor", { status: swept.status, body: swept.body, actor: svc });

    const loaded = await send(admin, "POST", "/api/sweep-loaded", { account: acct, label: "swept late" });
    const late = by(await history(admin), "swept late");
    check("service: a write saved after the service principal's block still names it, not the caller",
      loaded.status < 300 && late?.kind === "service" && late?.name === "service:Janitor", { status: loaded.status, body: loaded.body, actor: late });

    const changed = await send(admin, "POST", "/api/sweep-changed", { account: acct, first: "mine", then: "swept after" });
    const both = await history(admin);
    check("service: a row the caller changed ahead of the block is recorded twice, each change under who made it",
      changed.status < 300 && by(both, "mine")?.id === "admin-a" && by(both, "swept after")?.name === "service:Janitor", { status: changed.status, body: changed.body, both });

    for (let n = 0; n < 2; n++) await send(admin, "POST", "/api/accounts", { label: "a turn" });
    const turned = await send(admin, "POST", "/api/sweep-turns", { account: acct, perAccount: "a turn" });
    const turns = (await history(admin)).body.slice(-4).map((e) => [e.changes.find((c) => c.field === "label")?.after, e.actor.name ?? e.actor.id]);
    check("service: in a loop, each turn's changes are recorded one by one, each under who made it",
      turned.status < 300 && JSON.stringify(turns) === JSON.stringify([["swept in turn", "service:Janitor"], ["mine in turn", "Admin A"], ["swept in turn", "service:Janitor"], ["mine in turn", "Admin A"]]), { status: turned.status, body: turned.body, turns });

    const moved = await send(admin, "POST", "/api/change-elsewhere", { account: acct, tenant: A2, first: "changed here", then: "changed there" });
    const { rows: entries } = await pglite.query(
      "select tenant_id, operating_tenant, after->>'label' as label from people.audit_entries where after->>'label' in ('changed here', 'changed there') order by at");
    const [{ label: kept }] = await q("select label from people.accounts where id = '" + acct + "'");
    check("tenant block: a row of the caller's tenant is not changed in another one, and the change made ahead of the block goes with it",
      moved.status === 403 && entries.length === 0 && kept !== "changed here" && kept !== "changed there", { status: moved.status, body: moved.body, entries, kept });

    // Neither Olga nor Tess is a member of A1.  Olga, working in B1, opens an
    // account in A1; Tess, switched into A1, changes it as the cause.
    const olga = claims("olga-91c", B1, "olga@b1.test");
    const tess = claims("tess-5d0", C1, "tess@c1.test");
    const rawOf = (r) => ["Olga Other", "olga", "tess", B1, C1].filter((s) => r.text.includes(s));
    const opened = await send(olga, "POST", "/api/open-elsewhere", { tenant: A1, label: "opened from B1" });
    const theirs = (await q("select id from people.accounts where label = 'opened from B1'"))[0]?.id;
    const entered = await history(admin, theirs);
    check("tenant block: a caller of another tenant is a pseudonym in the history of the tenant the block entered",
      opened.status < 300 && entered.body?.length === 1 && entered.body[0].actor?.kind === "pseudonym" && /^actor_[0-9a-f]{24}$/.test(entered.body[0].actor.id) && rawOf(entered).length === 0,
      { status: opened.status, body: opened.body, entered: entered.body, raw: rawOf(entered) });
    const asCause = await send(tess, "POST", "/api/relabel-as-cause", { account: theirs, label: "as the cause" }, { "x-tenant-context": A1, "x-access-reason": "ticket-42" });
    const caused = await history(admin, theirs);
    check("cause block: so is the cause of another tenant",
      asCause.status < 300 && by(caused, "as the cause")?.kind === "pseudonym" && rawOf(caused).length === 0,
      { status: asCause.status, body: asCause.body, actor: by(caused, "as the cause"), raw: rawOf(caused) });

    // The reaction to a shared event runs as the system.  It names who raised the
    // event only in the tenant they worked in.
    const overview = (await ok(olga, "POST", "/api/overviews", { title: "overview" })).id;
    await ok(olga, "POST", "/api/overviews/" + overview + "/announce", { tenant: A1, label: "announced to A1" });
    await ok(olga, "POST", "/api/overviews/" + overview + "/announce", { tenant: B1, label: "announced to B1" });
    const idOf = async (label) => (await q("select id from people.accounts where label = '" + label + "'"))[0]?.id;
    await until(async () => (await idOf("announced to A1")) && (await idOf("announced to B1")));
    // The entry of a block names the tenant entered twice, on itself and in its actor.
    const { rows: blockEntries } = await pglite.query(
      "select operating_tenant, actor->>'operatingTenant' as acting from people.audit_entries where kind = 'override' and action = 'openAnnounced.Announced' order by at");
    check("shared event: each entry into a tenant names that tenant, and its actor works in it",
      JSON.stringify(blockEntries) === JSON.stringify([A1, B1].map((t) => ({ operating_tenant: t, acting: t }))), blockEntries);
    const inA1 = await history(admin, await idOf("announced to A1"));
    const inB1 = await history(olga, await idOf("announced to B1"));
    check("shared event: the tenant a reaction enters is not told which user of another tenant caused it",
      inA1.status === 200 && inA1.body.length === 1 && inA1.body[0].actor.isSystem === true && inA1.body[0].actor.causedBy === null && rawOf(inA1).length === 0,
      { status: inA1.status, body: inA1.body, raw: rawOf(inA1) });
    check("shared event: in the tenant they worked in, the reaction still names them",
      inB1.status === 200 && inB1.body[0]?.actor.causedBy === "olga-91c", { status: inB1.status, body: inB1.body });

    // batched
    check("batched: one membership read per history read, however many actors", reads === 1, reads);

    // rule entry: no membership, so no role — a role gate refuses
    const samRename = await send(sam, "POST", "/api/members/00000000-0000-4000-8000-0000000000a7/rename", { to: "x" }, { "x-tenant-context": A1, "x-access-reason": "ticket-42" });
    check("rule entry: a caller admitted by a crossTenant rule acts with no membership, and a role gate refuses them",
      samRename.status === 403 && !/no active membership/.test(samRename.text), samRename.body);

    // member switch
    const bea = claims("bea", B1, "bea@b1.test");
    const lea = claims("lea", B1, "lea@b1.test");
    const nate = claims("nate", B1, "nate@b1.test");
    const into = { "x-tenant-context": A1 };
    const asBea = await send(bea, "GET", "/api/accounts", undefined, into);
    check("member switch: an active member of A1 whose home org is B1 operates in A1",
      asBea.status === 200 && JSON.stringify(asBea.body).includes(acct), { status: asBea.status });
    await ok(bea, "POST", "/api/accounts/" + acct + "/update", { label: "six" }, into);
    const beaRecords = await q("select count(*)::int as n from people.access_records where actor = 'bea'");
    check("member switch: a member needs no reason and leaves no access record", beaRecords[0]?.n === 0, beaRecords);
    const beaActor = by(await history(admin), "six");
    check("member switch: a member from another org is named as a member in the history",
      beaActor?.kind === "member" && beaActor?.name === "Bea Guest", beaActor);
    const asLea = await send(lea, "GET", "/api/accounts", undefined, into);
    const asNate = await send(nate, "GET", "/api/accounts", undefined, into);
    check("member switch: a caller who left A1, and one who never joined, is refused the switch",
      [asLea, asNate].every((r) => r.status === 403 && !r.text.includes(acct) && /tenant context/.test(r.body?.detail ?? "")),
      { lea: asLea.body, nate: asNate.body });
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

function bareEntrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { createHmac } from "node:crypto";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

const A1 = ${J(A1)}, B1 = ${J(B1)}, KEY = ${J(KEY)};
const claims = (id, tenantId, email, staff = false) =>
  bearer({ id, tenantId, role: "admin", email, staff });

export async function run() {
  process.env.HISTORY_PSEUDONYM_KEY = KEY;
  const pglite = new PGlite();
  let booted;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db, { infra: "in-process" });
    const send = async (who, method, path, body, headers = {}) => {
      const r = await booted.app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", authorization: who, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      return { status: r.status, text, body: text ? JSON.parse(text) : null };
    };
    const carol = claims("carol", A1, "carol@a1.test");
    const sam = claims("support-7f3", B1, "sam.support@b1.test", true);
    const acct = (await send(carol, "POST", "/api/accounts", { label: "one", note: "kept" })).body.id;
    const changed = await send(sam, "POST", "/api/accounts/" + acct + "/update", { label: "two" }, { "x-tenant-context": A1, "x-access-reason": "ticket-42" });

    const id = "actor_" + createHmac("sha256", KEY).update(A1 + "\\u0000" + "support-7f3").digest("hex").slice(0, 24);
    for (const path of ["/history", "/trail"]) {
      const trail = await send(carol, "GET", "/api/accounts/" + acct + path);
      const [own, foreign] = (trail.body?.items ?? []).map((e) => e.actor);
      check("bare: " + path + " shows another tenant's actor as an opaque id with their access reason",
        changed.status < 300 && trail.status === 200 && trail.body.total === 2 &&
          JSON.stringify(foreign) === JSON.stringify({ kind: "pseudonym", id, name: null, role: null, reason: "ticket-42" }),
        { changed: changed.status, foreign });
      const leaked = ["support-7f3", "sam.support", "carol@a1.test", B1].filter((s) => trail.text.includes(s));
      check("bare: " + path + " holds nothing else of theirs, and nobody's email", leaked.length === 0, leaked);
      check("bare: " + path + " keeps the stored copy of the tenant's own actor",
        own?.id === "carol" && own.homeTenant === A1 && !("kind" in own), own);
    }
    // The audit store: the same rows, read whole.
    const items = (r) => r.body?.items ?? r.body ?? [];
    const list = await send(carol, "GET", "/api/audit_entries/people");
    const entryOf = (rows, who) => rows.find((e) => e.targetType === "Account" && (e.actor?.id === "carol") === (who === "own"));
    const foreignId = entryOf(items(list), "foreign")?.id;
    const one = await send(carol, "GET", "/api/audit_entries/people/" + foreignId);
    const about = await send(carol, "GET", "/api/audit/about/" + acct);
    for (const [name, r, rows] of [["the list", list, items(list)], ["by id", one, [one.body]], ["a handler's criterion read", about, items(about)]]) {
      const actor = entryOf(rows, "foreign")?.actor;
      check("audit store: " + name + " shows another tenant's actor as an opaque id with their access reason",
        r.status === 200 && JSON.stringify(actor) === JSON.stringify({ kind: "pseudonym", id, name: null, role: null, reason: "ticket-42" }), { status: r.status, body: r.body });
      const raw = ["support-7f3", "sam.support", "carol@a1.test"].filter((s) => r.text.includes(s));
      check("audit store: " + name + " holds nothing else of theirs, and nobody's email", raw.length === 0, raw);
    }
    check("audit store: the tenant's own actor is kept as stored",
      entryOf(items(list), "own")?.actor?.homeTenant === A1, entryOf(items(list), "own"));
    // \`read AuditEntry\` is the grant to what was recorded: no mask is applied to it.
    const masked = await send(carol, "GET", "/api/accounts/" + acct);
    check("audit store: a recorded value is shown as recorded to a caller its field's mask refuses",
      masked.status === 200 && !masked.text.includes("kept") && entryOf(items(list), "own")?.after?.note === "kept", { masked: masked.body, own: entryOf(items(list), "own") });
    const theirs = await send(claims("bo", B1, "bo@b1.test"), "GET", "/api/audit_entries/people");
    check("audit store: another tenant reads none of these entries",
      theirs.status === 200 && !theirs.text.includes(acct), theirs.body);
    delete process.env.HISTORY_PSEUDONYM_KEY;
    const keyless = await send(carol, "GET", "/api/accounts/" + acct + "/history");
    check("no key: the read answers, with the other tenant's actor hidden outright",
      keyless.status === 200 && keyless.body.total === 2 && keyless.body.items[0].actor.id === "carol" &&
        JSON.stringify(keyless.body.items[1].actor) === JSON.stringify({ kind: "pseudonym", id: null, name: null, role: null, reason: "ticket-42" }) &&
        !keyless.text.includes("support-7f3") && !keyless.text.includes(B1), keyless);
    const other = await send(sam, "GET", "/api/accounts/" + acct + "/history");
    check("bare: the other tenant cannot read the trail", other.status === 404 && !other.text.includes("carol"), other);
  } catch (err) {
    check("bare: harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await booted?.stop();
    await pglite.close();
  }
  return checks;
}
`;
}

/** What the app logs about pseudonyms as it loads, without the key and with it. */
function bootLogCheck(model, bundle) {
  const said = (key) => {
    const { HISTORY_PSEUDONYM_KEY: _, ...env } = process.env;
    const out = execFileSync("node", ["-e", `await import(${J(pathToFileURL(bundle).href)})`, "--input-type=module"], {
      cwd: HERE, encoding: "utf8", env: { ...env, LOG_LEVEL: "warn", ...(key ? { HISTORY_PSEUDONYM_KEY: key } : {}) },
    });
    return out.split("\n").filter((l) => l.includes('"history_pseudonyms_off"')).length;
  };
  const detail = { without: said(undefined), with: said(KEY) };
  return { name: `no key: ${model} says once at start that pseudonyms are off`, ok: detail.without === 1 && detail.with === 0, detail };
}

/** Run the checks of both models; returns the checks. */
export async function runHistoryActorChecks() {
  return [
    ...(await runModel("history-actors", entrySource)),
    ...(await runModel("history-actors-bare", bareEntrySource)),
  ];
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
async function runModel(model, source) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-history-actors-"));
  const workDir = join(HERE, ".work", model);
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, `${model}.ddd`);
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, source(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    process.env.LOG_LEVEL ??= "silent";
    const { run } = await import(pathToFileURL(bundle).href);
    return [...(await run()), bootLogCheck(model, bundle)];
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runHistoryActorChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} history-actor checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
