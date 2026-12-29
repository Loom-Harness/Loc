// The membership entry's listeners under default-deny, checked on the booted
// app of `membership-default-deny.ddd`: a founded tenant gets its owner's
// invite, the owner binds it, and a person's erasure request blanks their
// membership of every tenant.  The two workflows' instance reads, closed to
// every caller, are refused.
//
//   node membership-default-deny.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { start } from "../support/fakes/oidc.mjs";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

/** The relay delivers a published event after the request: read until `done`,
 *  or for five seconds, and answer what was read last. */
async function until(read, done) {
  let got = await read();
  for (let i = 0; i < 100 && !done(got); i += 1) {
    await new Promise((r) => setTimeout(r, 50));
    got = await read();
  }
  return got;
}

const person = (username, sub, permissions = []) => ({
  username,
  password: username,
  claims: { sub, email: `${username}@x.test`, emailVerified: true, permissions },
});
/** The platform operator founds tenants; the others are ordinary people. */
const PERSONAS = [
  person("root", "root", ["core.found"]),
  person("ada", "ada"),
  person("bob", "bob"),
  person("cat", "cat"),
  person("dee", "dee"),
  person("fay", "fay"),
  person("gus", "gus"),
  person("hal", "hal"),
];

function appSource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

export async function migrate(pglite) {
  ${applyMigrationsStmt(deplDir)}
}

export function boot(pglite) {
  return bootApp(drizzle(pglite, { schema }));
}
`;
}

async function run(mod, issuer) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let stop;
  try {
    await mod.migrate(pglite);
    const booted = await mod.boot(pglite);
    stop = booted.stop;
    const tokens = {};
    for (const p of PERSONAS) tokens[p.username] = await issuer.mint(p.username);
    const send = async (who, method, path, { tenant, body } = {}) => {
      const res = await booted.app.fetch(
        new Request(`http://x${path}`, {
          method,
          headers: {
            authorization: `Bearer ${tokens[who]}`,
            ...(tenant ? { "x-tenant": tenant } : {}),
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
          },
          body: body !== undefined ? J(body) : undefined,
        }),
      );
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    /** Sign `persona` in under another verified address, as `alias`. */
    const signIn = async (alias, persona, claims) => {
      tokens[alias] = await issuer.mint(persona, claims);
    };
    const memberships = async (who) => (await send(who, "GET", "/api/me/memberships")).body;
    /** Found a tenant naming `owner`; its id. */
    const found = async (name, owner) => {
      const res = await send("root", "POST", "/api/orgs", { body: { name, owner: `${owner}@x.test` } });
      check(`${name} is founded`, res.status === 201, res);
      return res.body.id;
    };

    const acme = await found("Acme", "ada");
    const globex = await found("Globex", "bob");
    const hers = await until(() => memberships("ada"), (m) => m.length === 1);
    check(
      "the founding listener invited the owner, who binds it",
      hers.length === 1 && hers[0].tenant === acme && hers[0].role === "owner",
      hers,
    );
    // A blank `owner` is refused on the field and founds nothing.  A value that
    // is no address is taken as written, and binds for a caller whose e-mail
    // claim is that value; an address binds its holder.
    for (const owner of ["", "   "]) {
      const res = await send("root", "POST", "/api/orgs", { body: { name: "Zed", owner } });
      check(
        `an owner ${J(owner)} is refused on its field`,
        res.status === 422 && res.body?.errors?.[0]?.pointer === "/owner",
        res,
      );
    }
    const zeds = await pglite.query(`select count(*)::int as n from people.orgs where name = 'Zed'`);
    check("and no tenant is founded", zeds.rows[0].n === 0, zeds.rows);
    await signIn("ada-login", "gus", { sub: "ada-login", email: "ada", emailVerified: true, permissions: [] });
    await signIn("hal", "hal", { sub: "hal", email: "hal@x.test", emailVerified: true, permissions: [] });
    for (const [who, owner] of [["ada-login", "ada"], ["hal", "hal@x.test"]]) {
      const res = await send("root", "POST", "/api/orgs", { body: { name: owner, owner } });
      check(`a tenant owned by ${J(owner)} is founded`, res.status === 201, res);
      const mine = await until(() => memberships(who), (m) => m.length === 1);
      check(
        `and ${J(owner)} binds as its owner`,
        mine.length === 1 && mine[0].tenant === res.body.id && mine[0].role === "owner",
        mine,
      );
    }
    const second = await pglite
      .query(
        `insert into people.members select (jsonb_populate_record(m, jsonb_build_object('id', gen_random_uuid()))).* from people.members m where status = 'active' limit 1`,
      )
      .then(
        () => "inserted",
        (err) => String(err?.message ?? err),
      );
    check("the database refuses a second active row of a person in a tenant", /duplicate key/.test(second), second);
    // Bob also joins Acme, so one erasure has two tenants to reach.
    const invited = await send("ada", "POST", "/api/members", {
      tenant: acme,
      body: { email: "bob@x.test", role: "clerk" },
    });
    check("the founded owner invites", invited.status === 201, invited);
    const his = await memberships("bob");
    check("bob holds both memberships", his.length === 2, his);

    for (const path of [
      "/api/workflows/member_founding/instances",
      "/api/workflows/member_erase_everywhere/instances",
    ]) {
      const res = await send("ada", "GET", path, { tenant: acme });
      check(`${path} is closed`, res.status === 403, res);
    }

    const asked = await send("bob", "POST", "/api/member_erasures", {
      tenant: globex,
      body: { user: "bob" },
    });
    check("bob files the erasure", asked.status === 201, asked);
    // Ada reads Acme's row; Bob's own Globex row is gone with his membership,
    // so it is read straight from the table.
    const inAcme = await until(
      () => send("ada", "GET", `/api/members/${invited.body.id}`, { tenant: acme }),
      (r) => r.body?.status === "erased",
    );
    check("the fan-out erased the Acme membership", inAcme.body?.status === "erased", inAcme);
    const rows = await pglite.query(
      `select tenant_id, status from people.members where "user" = 'bob' order by tenant_id`,
    );
    check(
      "the fan-out erased both memberships",
      rows.rows.length === 2 &&
        rows.rows.every((r) => r.status === "erased") &&
        new Set(rows.rows.map((r) => r.tenant_id)).has(globex),
      rows.rows,
    );
    await ownersOnly({ send, check, memberships, acme, signIn, pglite });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    if (stop) await stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}

/** The founder ceiling and the one-invite-per-address rule, in Acme. */
async function ownersOnly({ send, check, memberships, acme, signIn, pglite }) {
  const at = { tenant: acme };
  const invite = (who, email, role) =>
    send(who, "POST", "/api/members", { ...at, body: { email: `${email}@x.test`, role } });
  const act = (who, id, verb, body = {}) =>
    send(who, "POST", `/api/members/${id}/${verb}`, { ...at, body });
  const roleOf = async (id) => (await send("ada", "GET", `/api/members/${id}`, at)).body;

  const catRow = (await invite("ada", "cat", "admin")).body.id;
  check("cat binds as admin", (await memberships("cat")).some((m) => m.role === "admin"));
  const adaRow = (await send("ada", "GET", "/api/members", at)).body.items.find((m) => m.user === "ada").id;
  const clerk = (await invite("cat", "clerk", "clerk")).body.id;
  check("an admin invites a clerk", clerk !== undefined, clerk);

  for (const [name, res] of [
    ["invite an owner", await invite("cat", "second", "owner")],
    ["make a clerk an owner", await act("cat", clerk, "change_role", { role: "owner" })],
    ["change an owner's role", await act("cat", adaRow, "change_role", { role: "clerk" })],
    ["revoke an owner", await act("cat", adaRow, "revoke")],
    ["erase an owner", await act("cat", adaRow, "erase")],
  ]) {
    check(`an admin may not ${name}`, res.status === 403, res);
  }
  const untouched = await roleOf(adaRow);
  check("the owner is untouched", untouched.role === "owner" && untouched.status === "active", untouched);
  const managed = await act("cat", clerk, "change_role", { role: "admin" });
  check("an admin re-roles everyone else", managed.status === 204, managed);

  const owner = await invite("ada", "dee", "owner");
  check("an owner invites an owner", owner.status === 201, owner);
  const dee = owner.body.id;
  check("dee binds as owner", (await memberships("dee")).some((m) => m.role === "owner"));
  const demoted = await act("ada", dee, "change_role", { role: "clerk" });
  const promoted = await act("ada", dee, "change_role", { role: "owner" });
  check("an owner takes and gives the role", demoted.status === 204 && promoted.status === 204, [demoted, promoted]);
  const revoked = await act("ada", dee, "revoke");
  const erased = await act("ada", dee, "erase");
  check("an owner revokes and erases an owner", revoked.status === 204 && erased.status === 204, [revoked, erased]);

  // Two invites to one address at once: one row, one refusal.
  const both = await Promise.all([invite("ada", "twin", "clerk"), invite("ada", "TWIN", "admin")]);
  const statuses = both.map((r) => r.status).sort();
  check("two concurrent invites make one row", statuses[0] === 201 && statuses[1] === 409, both);
  const open = both.find((r) => r.status === 409)?.body?.detail;
  check("the refusal says to revoke the open invite", /revoke it first/.test(open ?? ""), open);
  const member = (await invite("ada", "cat", "clerk")).body?.detail;
  check("and that a member holds the address", /already has a membership/.test(member ?? ""), member);

  // An invite takes a role of the catalogue and an e-mail address, and a role
  // change a role of the catalogue.  Each refusal names its field.
  const rows = async () => (await send("ada", "GET", "/api/members", at)).body.items.length;
  const before = await rows();
  for (const [name, res, pointer] of [
    ["an undeclared role", await invite("ada", "eve", "nonsense"), "/role"],
    ["a role that only starts like one", await invite("ada", "eve", "ownerx"), "/role"],
    ["a value that is no address", await send("ada", "POST", "/api/members", { ...at, body: { email: "not-an-email", role: "clerk" } }), "/email"],
    ["an empty form", await send("ada", "POST", "/api/members", { ...at, body: { role: "clerk" } }), "/email"],
    ["a change to an undeclared role", await act("ada", clerk, "change_role", { role: "nonsense" }), "/role"],
  ]) {
    check(`${name} is refused on its field`, res.status === 422 && res.body?.errors?.[0]?.pointer === pointer, res);
  }
  check("and no row is written", (await rows()) === before, await rows());
  check("and the role is unchanged", (await roleOf(clerk)).role === "admin", await roleOf(clerk));

  // An invite carries its time, and one past the ttl binds nothing.
  const old = (await invite("ada", "fay.old", "admin")).body.id;
  const timed = await roleOf(old);
  check("an invite carries the time it was made", typeof timed.invitedAt === "string", timed);
  await pglite.query(`update people.members set invited_at = now() - interval '15 days' where id = '${old}'`);
  await signIn("fay.old", "fay", { sub: "fay", email: "fay.old@x.test", emailVerified: true, permissions: [] });
  check("an expired invite binds nothing", !(await memberships("fay.old")).some((m) => m.tenant === acme));
  await act("ada", old, "revoke");

  await revocationChecks({ send, check, memberships, acme, signIn, pglite });

  // `leave` is the member's own act, the last owner's included.
  const left = await act("cat", catRow, "leave");
  const lastLeft = await act("ada", adaRow, "leave");
  check("a member and the last owner leave", left.status === 204 && lastLeft.status === 204, [left, lastLeft]);
}

/** A revocation (`revoke` or `erase`) refuses the invites issued before it to
 *  any address of the person, in that tenant; a later invite binds, and
 *  `leave` refuses none.  Fay signs in under several addresses. */
async function revocationChecks({ send, check, memberships, acme, signIn, pglite }) {
  const at = { tenant: acme };
  const invite = async (email) =>
    (await send("ada", "POST", "/api/members", { ...at, body: { email, role: "admin" } })).body.id;
  const act = (who, id, verb) => send(who, "POST", `/api/members/${id}/${verb}`, { ...at, body: {} });
  const row = async (id) => (await send("ada", "GET", `/api/members/${id}`, at)).body;
  const inAcme = async () => (await memberships("fay")).filter((m) => m.tenant === acme);
  // An admin reads the member list; a caller with no membership does not.
  const reaches = async (who) => (await send(who, "GET", "/api/members", at)).status;
  const address = async (alias) => {
    await signIn(alias, "fay", { sub: "fay", email: `${alias}@x.test`, emailVerified: true, permissions: [] });
    return alias;
  };

  for (const verb of ["revoke", "erase"]) {
    const held = await invite("fay@x.test");
    check(`${verb}: fay is a member`, (await inAcme()).length === 1);
    // An open invite to another address of hers, older than the revocation.
    const spare = await invite(`fay.${verb}@x.test`);
    const done = await act("ada", held, verb);
    check(`${verb}: the membership ends`, done.status === 204, done);
    const other = await address(`fay.${verb}`);
    const before = await reaches(other);
    check(`${verb}: the earlier invite binds nothing`, before === 403, before);
    const feed = (await memberships(other)).filter((m) => m.tenant === acme);
    check(`${verb}: the feed binds nothing either`, feed.length === 0, feed);
    // A row with no invite time counts as issued before.
    await pglite.query(`update people.members set invited_at = null where id = '${spare}'`);
    check(`${verb}: nor without an invite time`, (await reaches(other)) === 403);
    const kept = await row(spare);
    check(`${verb}: the invite stays pending`, kept.status === "invited", kept);
    await act("ada", spare, "revoke");
    const again = await invite("fay@x.test");
    const after = await reaches("fay");
    check(`${verb}: a later invite binds`, after === 200 && (await row(again)).status === "active", after);
    // Leaving is not a revocation: an open invite lets her back in.
    if (verb === "revoke") {
      const open = await invite("fay.leave@x.test");
      const left = await act("fay", again, "leave");
      check("leave: fay leaves", left.status === 204, left);
      const leaver = await address("fay.leave");
      const back = await reaches(leaver);
      check("leave: the open invite binds", back === 200 && (await row(open)).status === "active", back);
      await act("fay", open, "leave");
    } else {
      await act("fay", again, "leave");
    }
  }
}

/** The one-active-membership index on a database that predates it: a chain
 *  whose first entry has no such index (the recorded entry with the index taken
 *  out), then the entry that adds it, applied over two active rows of one person
 *  in one tenant.  It refuses, naming the pair and changing nothing, and applies
 *  once the rows are repaired. */
async function migrationGuardChecks(dir) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const ddd = join(dir, "model.ddd");
  writeFileSync(ddd, readFileSync(join(HERE, "membership-default-deny.ddd"), "utf8"));
  const cli = (...args) =>
    execFileSync("node", [join(REPO, "bin/cli.js"), ...args], { stdio: "pipe" });
  cli("migrate", "add", "initial", ddd);
  const chain = join(dir, "migrations", "contexts", "People");
  const [first] = readdirSync(chain);
  const entry = JSON.parse(readFileSync(join(chain, first), "utf8"));
  const INDEX = "members_tenant_id_user_uq";
  const without = (t) => {
    if (t?.name === "members") t.indexes = t.indexes.filter((i) => i.name !== INDEX);
  };
  // A database that predates the index predates the revocation times too.
  entry.steps = entry.steps.filter((s) => !(s.op === "sqlExec" && /__(issued|revoked|membership|members_times)/.test(s.sql)));
  for (const step of entry.steps) without(step.table);
  for (const table of entry.schema.tables) without(table);
  writeFileSync(join(chain, first), JSON.stringify(entry, null, 2));
  cli("migrate", "add", "one-active-member", ddd);
  cli("generate", "system", ddd, "-o", join(dir, "out"));

  const sqlDir = join(dir, "out", "d", "migrations", "contexts", "People");
  const files = readdirSync(sqlDir).filter((f) => f.endsWith(".sql")).sort();
  const sql = (name) => readFileSync(join(sqlDir, name), "utf8");
  const [initial, guarded, concurrent] = files;
  const { PGlite } = await import("@electric-sql/pglite");
  const pglite = new PGlite();
  const failure = (run) =>
    run.then(
      () => "",
      (err) => String(err?.message ?? err),
    );
  try {
    await pglite.exec(sql(initial));
    const row = (n) =>
      `insert into people.members (id, tenant_id, "user", role, name, status, row_version) values ('00000000-0000-4000-8000-00000000000${n}', '00000000-0000-4000-8000-0000000000a1', 'ben', 'clerk', '', 'active', 1)`;
    await pglite.exec(`${row(1)}; ${row(2)}`);
    const refused = await failure(pglite.exec(sql(guarded)));
    check("the migration refuses duplicated rows, naming the pair", /\(00000000-0000-4000-8000-0000000000a1, ben\)/.test(refused) && /nothing was changed/.test(refused), refused);
    const kept = await pglite.query(`select count(*)::int as n from people.members where status = 'active'`);
    check("and changes no row", kept.rows[0].n === 2, kept.rows);
    await pglite.exec(`update people.members set status = 'revoked' where id = '00000000-0000-4000-8000-000000000002'`);
    await pglite.exec(sql(guarded));
    for (const statement of sql(concurrent).split("--> statement-breakpoint")) await pglite.exec(statement);
    // The row revoked before the chain carried revocation times counts from now.
    const stamped = await pglite.query(`select count(*)::int as n from people.members where "__revoked_at" is not null`);
    check("the migration times the rows already revoked", stamped.rows[0].n === 1, stamped.rows);
    const again = await failure(pglite.exec(row(3)));
    check("after the repair it applies, and the index holds", /duplicate key/.test(again), again);
  } catch (err) {
    check("migration harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await pglite.close().catch(() => undefined);
  }
  return checks;
}

/** Generate, bundle, run; returns the checks. */
export async function runMembershipDefaultDenyChecks({ model } = {}) {
  const issuer = await start({ personas: PERSONAS, audience: "loom-behavioural" });
  const genDir = mkdtempSync(join(tmpdir(), "loom-membership-default-deny-"));
  const workDir = join(HERE, ".work", "membership-default-deny");
  mkdirSync(workDir, { recursive: true });
  const before = { ...process.env };
  Object.assign(process.env, issuer.env);
  process.env.LOG_LEVEL ??= "silent";
  try {
    const ddd = model ?? join(HERE, "membership-default-deny.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", ddd, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "app.mts");
    writeFileSync(entry, appSource(join(genDir, "d")));
    const bundle = join(workDir, `app-${Date.now()}.mjs`);
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const checks = await run(await import(pathToFileURL(bundle).href), issuer);
    if (!model) checks.push(...(await migrationGuardChecks(mkdtempSync(join(genDir, "chain-")))));
    return checks;
  } finally {
    for (const k of Object.keys(issuer.env)) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
    await issuer.stop();
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const checks = await runMembershipDefaultDenyChecks({ model: process.argv[2] });
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}\n`);
    if (!c.ok) process.stdout.write(`      ${J(c.detail)}\n`);
  }
  process.exit(checks.length === 0 || checks.some((c) => !c.ok) ? 1 : 0);
}
