import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bearer, startTestIssuer } from "../support/bearer.mjs";
import {
  freePort,
  generate,
  handleFor,
  killChild,
  type PgServer,
  readFixtureFile,
  resetDatabase,
  startPgServer,
  waitForReady,
} from "./support/migration-evolution-harness.js";
import { installGeneratedProject } from "./support/npm-install.js";

// ---------------------------------------------------------------------------
// Runtime-role gate — a migrator role owns the schema, a runtime role owns
// nothing, so the REVOKE on an append-only table binds.
//
// The generated node backend boots with MIGRATOR_DATABASE_URL (the owner) and
// DATABASE_URL (the runtime role).  The migrator applies the chains and grants
// the runtime role its privileges (`db/migrate.ts`, `runtime-grants.json`).
// An UPDATE or DELETE issued AS the runtime role on the `is appendOnly`
// table is refused by Postgres; an INSERT and a SELECT are not.
//
// Control (the mutation): the same UPDATE succeeds once the runtime role owns
// the table — an owner is not bound by a REVOKE it can undo — which proves the
// refusal comes from the role split and not from the statement.
//
// A service that signs in as a role the REVOKE does not bind (a superuser, the
// owner, a member of the owner) refuses to start.  The role DATABASE_URL names is
// the one that gets the rights, and the cron timers claim their ticks as it.
//
// Opt-in: LOOM_RUNTIME_ROLE_E2E=1.  Needs docker (postgres sidecar) or
// LOOM_MIGRATION_PG_URL, plus host `psql`.
// ---------------------------------------------------------------------------

const ENABLED = process.env.LOOM_RUNTIME_ROLE_E2E === "1";

const ROLE = "d_runtime";

function urlFor(s: PgServer, user: string, password: string, db: string): string {
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${s.host}:${s.port}/${db}`;
}

/** One statement over host `psql`; resolves to stdout, or to the stderr of a refusal. */
function run(url: string, sql: string): { ok: boolean; out: string } {
  try {
    const out = execFileSync("psql", [url, "-tAqc", sql], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
    });
    return { ok: true, out: out.toString().trim() };
  } catch (e) {
    const err = e as { stderr?: Buffer; message?: string };
    return { ok: false, out: err.stderr?.toString() ?? err.message ?? String(e) };
  }
}

interface Booted {
  owner: string;
  asRuntime: string;
  base: string;
  server: PgServer;
  appDir: string;
}

/** A corpus fixture, as `withRuntimeRole` takes it. */
const corpus = (name: string): string => `../../../fixtures/corpus/${name}`;

/** Generate `fixture` (a path relative to the migration-evolution fixtures,
 *  as `readFixtureFile` reads it) for node, boot it as the runtime role against
 *  a fresh database (the role is made the way the compose db-init makes it),
 *  and hand the booted server to `body`.  `named` sets RUNTIME_DB_ROLE as compose
 *  does; without it the app is told its two URLs only. */
async function withRuntimeRole(
  fixture: string,
  body: (b: Booted) => Promise<void>,
  named = true,
): Promise<void> {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-runtime-role-"));
  const appDir = path.join(tree, "d");
  const server = await startPgServer();
  let child: ReturnType<typeof spawn> | undefined;
  try {
    resetDatabase(server, "d");
    const owner = urlFor(server, server.user, server.password, "d");
    const pg0 = urlFor(server, server.user, server.password, "postgres");
    // Roles are cluster-wide: on a shared server (LOOM_MIGRATION_PG_URL) the
    // previous case's role outlives its dropped database.
    expect(run(pg0, `DROP ROLE IF EXISTS ${ROLE}`).ok).toBe(true);
    expect(run(pg0, `CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE}'`).ok).toBe(true);
    expect(run(pg0, `GRANT CONNECT ON DATABASE d TO ${ROLE}`).ok).toBe(true);

    generate(readFixtureFile(fixture), "node", tree);
    installGeneratedProject(appDir, { timeout: 180_000 });

    const port = await freePort();
    child = spawn("npx", ["tsx", "host/index.ts"], {
      cwd: appDir,
      env: {
        ...process.env,
        DATABASE_URL: urlFor(server, ROLE, ROLE, "d"),
        MIGRATOR_DATABASE_URL: owner,
        ...(named ? { RUNTIME_DB_ROLE: ROLE } : {}),
        PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const h = handleFor(child, `http://127.0.0.1:${port}`);
    await waitForReady(h.handle.base, h.handle.bootLog, 90_000);
    await body({
      owner,
      asRuntime: urlFor(server, ROLE, ROLE, "d"),
      base: h.handle.base,
      server,
      appDir,
    });
  } finally {
    killChild(child);
    server.stop();
    fs.rmSync(tree, { recursive: true, force: true });
  }
}

/** Start the app in `appDir` with `env`, and answer what it wrote when it gave up. */
function refusal(
  appDir: string,
  env: Record<string, string>,
): { code: number | null; out: string } {
  const started = spawnSync("npx", ["tsx", "host/index.ts"], {
    cwd: appDir,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { code: started.status, out: `${started.stdout}${started.stderr}` };
}

/** Start the app, wait until it serves, and find that its login can neither change nor
 *  empty the trail. */
async function startsAndIsBound(
  appDir: string,
  env: { DATABASE_URL: string; PORT: string } & Record<string, string>,
  what: string,
): Promise<void> {
  const child = spawn("npx", ["tsx", "host/index.ts"], {
    cwd: appDir,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  try {
    const { handle } = handleFor(child, `http://127.0.0.1:${env.PORT}`);
    await waitForReady(handle.base, handle.bootLog, 90_000);
    for (const sql of ["UPDATE c.audit_entries SET action = 'x'", "TRUNCATE c.audit_entries"])
      expect(run(env.DATABASE_URL, sql).out, `${what}: ${sql}`).toMatch(/permission denied/);
    expect(run(env.DATABASE_URL, "SELECT count(*) FROM c.audit_entries").ok, what).toBe(true);
  } finally {
    killChild(child);
  }
}

describe.skipIf(!ENABLED)(
  "runtime-role gate over the generated node backend (LOOM_RUNTIME_ROLE_E2E=1)",
  () => {
    // The apps with `auth: required` read their provider from the environment they inherit.
    let issuer: Awaited<ReturnType<typeof startTestIssuer>>;
    beforeAll(async () => {
      issuer = await startTestIssuer();
    });
    afterAll(() => issuer?.stop());

    it("refuses UPDATE/DELETE on an append-only table as the runtime role; an owner is not bound", async () => {
      await withRuntimeRole(
        corpus("append-only.ddd"),
        async ({ owner, asRuntime, base, server }) => {
          // The runtime role owns nothing.
          expect(
            run(owner, `SELECT tableowner FROM pg_tables WHERE tablename = 'entries'`).out,
          ).toBe(server.user);

          // A row written through the running server (as the runtime role).
          const res = await fetch(`${base}/api/entries`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ memo: "opening", amount: 100 }),
          });
          expect(res.status).toBeLessThan(300);

          expect(run(asRuntime, `SELECT count(*) FROM ledger.entries`).out).toBe("1");
          const upd = run(asRuntime, `UPDATE ledger.entries SET memo = 'changed'`);
          expect(upd.ok, upd.out).toBe(false);
          expect(upd.out).toMatch(/permission denied for table entries/);
          const del = run(asRuntime, `DELETE FROM ledger.entries`);
          expect(del.ok, del.out).toBe(false);
          expect(del.out).toMatch(/permission denied for table entries/);
          expect(run(owner, `SELECT memo FROM ledger.entries`).out).toBe("opening");

          // Control: ownership lifts the REVOKE, so the refusal above is the role split.
          expect(run(owner, `ALTER TABLE ledger.entries OWNER TO ${ROLE}`).ok).toBe(true);
          const owned = run(asRuntime, `UPDATE ledger.entries SET memo = 'changed'`);
          expect(owned.ok, owned.out).toBe(true);
        },
      );
    }, 480_000);

    it("the built-in AuditEntry store is insert-only for the runtime role", async () => {
      await withRuntimeRole(corpus("change-audited.ddd"), async ({ owner, asRuntime }) => {
        const table = "orders.audit_entries";
        expect(run(asRuntime, `SELECT count(*) FROM ${table}`).ok).toBe(true);
        for (const verb of ["INSERT", "SELECT"]) {
          expect(
            run(owner, `SELECT has_table_privilege('${ROLE}', '${table}', '${verb}')`).out,
            verb,
          ).toBe("t");
        }
        const upd = run(asRuntime, `UPDATE ${table} SET action = 'x'`);
        expect(upd.ok, upd.out).toBe(false);
        expect(upd.out).toMatch(/permission denied for table audit_entries/);
        const del = run(asRuntime, `DELETE FROM ${table}`);
        expect(del.ok, del.out).toBe(false);
        expect(del.out).toMatch(/permission denied for table audit_entries/);

        // Control: ownership lifts the REVOKE.
        expect(run(owner, `ALTER TABLE ${table} OWNER TO ${ROLE}`).ok).toBe(true);
        const owned = run(asRuntime, `UPDATE ${table} SET action = 'x'`);
        expect(owned.ok, owned.out).toBe(true);
      });
    }, 480_000);

    it("a cron timer's watermark is the runtime role's to read and write, with no chain in the system schema", async () => {
      await withRuntimeRole("../runtime-role/cron-timer.ddd", async ({ owner, asRuntime }) => {
        // No migration chain lands in the deployable's own schema: the
        // watermark is created there at boot, by the scheduler, as the owner.
        expect(
          run(
            owner,
            `SELECT string_agg(table_name, ',') FROM information_schema.tables WHERE table_schema = 'd'`,
          ).out,
        ).toBe("__timer_runs");
        // The first boot records the baseline watermark AS the runtime role.
        const seen = run(asRuntime, `SELECT timer FROM d.__timer_runs`);
        expect(seen.ok, seen.out).toBe(true);
        expect(seen.out).toBe("timer_sweep");
        const upd = run(asRuntime, `UPDATE d.__timer_runs SET last_fired_at = now()`);
        expect(upd.ok, upd.out).toBe(true);
      });
    }, 480_000);

    it("two URLs are enough: the app's own role gets the rights, and claims the cron mark", async () => {
      await withRuntimeRole(
        "../runtime-role/audited-timer.ddd",
        async ({ owner, asRuntime }) => {
          expect(run(asRuntime, `SELECT count(*) FROM c.audit_entries`).ok).toBe(true);
          expect(run(asRuntime, `DELETE FROM c.audit_entries`).out).toMatch(/permission denied/);
          const mark = run(asRuntime, `SELECT timer FROM d.__timer_runs`);
          expect(mark.out, mark.out).toBe("timer_beat");
          expect(
            run(owner, `SELECT tableowner FROM pg_tables WHERE tablename = '__timer_runs'`).out,
          ).not.toBe(ROLE);
        },
        false,
      );
    }, 480_000);

    // An empty database, and a login that may create nothing in it.
    it("MikroORM migrates as the owner and gives the app's role its rights", async () => {
      await withRuntimeRole(
        "../runtime-role/mikroorm.ddd",
        async ({ owner, asRuntime, base }) => {
          for (const table of ["notes", "entries", "__timer_runs"])
            expect(
              run(owner, `SELECT tableowner FROM pg_tables WHERE tablename = '${table}'`).out,
              table,
            ).not.toMatch(new RegExp(`^(?:${ROLE})?$`));
          const added = await fetch(`${base}/api/entries`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ memo: "opening" }),
          });
          expect(added.status).toBe(201);
          expect(run(asRuntime, "SELECT count(*) FROM c.notes WHERE text = 'seeded'").out).toBe(
            "1",
          );
          expect(run(asRuntime, "UPDATE c.notes SET text = text").ok).toBe(true);
          expect(run(asRuntime, "SELECT timer FROM d.__timer_runs").out).toBe("timer_beat");
          for (const sql of ["DELETE FROM c.entries", "CREATE TABLE c.mine (n int)"])
            expect(run(asRuntime, sql).out, sql).toMatch(/permission denied/);
        },
        false,
      );
    }, 480_000);

    it("an access record can be counted up by the app's role, and not otherwise changed", async () => {
      await withRuntimeRole(corpus("access-record.ddd"), async ({ owner, asRuntime, base }) => {
        const [HOME, OTHER] = ["a1", "b2"].map((n) => `00000000-0000-4000-8000-0000000000${n}`);
        const claims = { id: "sam", tenantId: HOME, role: "support" };
        const enter = () =>
          fetch(`${base}/api/notes`, {
            headers: {
              authorization: bearer(claims),
              "x-tenant-context": OTHER!,
              "x-access-reason": "ticket 1",
            },
          }).then((r) => r.status);
        expect([await enter(), await enter()]).toEqual([200, 200]);
        const row = `SELECT actor, reason, count FROM directory.access_records`;
        expect(run(owner, row).out).toBe("sam|ticket 1|2");
        for (const change of [
          "UPDATE directory.access_records SET reason = 'x'",
          "UPDATE directory.access_records SET actor = 'x', count = 1",
          "UPDATE directory.access_records SET tenant_id = gen_random_uuid()",
          "UPDATE directory.access_records SET first_seen = now()",
          "DELETE FROM directory.access_records",
        ]) {
          expect(run(asRuntime, change).out, change).toMatch(/permission denied for table/);
        }
        expect(run(owner, row).out).toBe("sam|ticket 1|2");
      });
    }, 480_000);

    it("a login that can change a protected table, however it came by it, is refused at the start", async () => {
      await withRuntimeRole("../runtime-role/audited-timer.ddd", async (b) => {
        const { owner, server, appDir } = b;
        const [LOGIN, GROUP, TABLE] = ["d_login", "d_group", "c.audit_entries"];

        const owned = run(
          owner,
          `SELECT tableowner FROM pg_tables WHERE tablename = 'audit_entries'`,
        );
        const version = Number(run(owner, "SHOW server_version_num").out);
        const superuser = urlFor(server, server.user, server.password, "d");
        /** Statements on top of a fresh LOGIN, itself a member of a fresh GROUP that holds
         *  nothing yet; what the app signs in with, LOGIN unless told. */
        const cases: Record<string, { sql: string[]; url?: string; starts?: true }> = {
          "nothing but its own rights": { sql: [], starts: true },
          "a leftover GRANT ALL, which the start repairs": {
            sql: [`GRANT ALL ON ALL TABLES IN SCHEMA c TO ${LOGIN}`],
            starts: true,
          },
          "a superuser": { sql: [], url: superuser },
          "a superuser that signs in as somebody less": {
            sql: [],
            url: `${superuser}?options=-c%20role%3D${ROLE}`,
          },
          "the owner of the table": { sql: [`ALTER TABLE ${TABLE} OWNER TO ${LOGIN}`] },
          "a member of the owner": { sql: [`ALTER TABLE ${TABLE} OWNER TO ${GROUP}`] },
          "the owner of the schema": { sql: [`ALTER SCHEMA c OWNER TO ${LOGIN}`] },
          "a group's right to delete": { sql: [`GRANT DELETE ON ${TABLE} TO ${GROUP}`] },
          "a group's right to truncate": { sql: [`GRANT TRUNCATE ON ${TABLE} TO ${GROUP}`] },
          "a group's right to set a trigger": { sql: [`GRANT TRIGGER ON ${TABLE} TO ${GROUP}`] },
          "a group's right on one column": {
            sql: [`GRANT UPDATE (action) ON ${TABLE} TO ${GROUP}`],
          },
          "a group it does not inherit from": {
            sql: [
              `GRANT UPDATE ON ${TABLE} TO ${GROUP}`,
              `REVOKE ${GROUP} FROM ${LOGIN}`,
              `ALTER ROLE ${LOGIN} NOINHERIT`,
              `GRANT ${GROUP} TO ${LOGIN}`,
            ],
          },
          "the predefined writers": {
            sql: [`ALTER ROLE ${LOGIN} NOINHERIT`, `GRANT pg_write_all_data TO ${LOGIN}`],
          },
          // Before Postgres 16 it could make itself a member of any other role.
          "a role that creates roles": {
            sql: [`ALTER ROLE ${LOGIN} CREATEROLE`],
            ...(version >= 160000 ? { starts: true } : {}),
          },
          "everybody's right": { sql: [`GRANT UPDATE ON ${TABLE} TO PUBLIC`] },
        };
        const reset = () => {
          for (const sql of [
            `ALTER TABLE ${TABLE} OWNER TO ${owned.out}`,
            `ALTER SCHEMA c OWNER TO ${owned.out}`,
            `REVOKE ALL ON ${TABLE} FROM PUBLIC`,
          ])
            expect(run(owner, sql).ok, sql).toBe(true);
          for (const role of [LOGIN, GROUP]) {
            run(owner, `DROP OWNED BY ${role}`);
            run(owner, `DROP ROLE IF EXISTS ${role}`);
          }
        };
        try {
          for (const [what, { sql, url, starts }] of Object.entries(cases)) {
            reset();
            for (const s of [
              `CREATE ROLE ${GROUP}`,
              `CREATE ROLE ${LOGIN} LOGIN PASSWORD '${LOGIN}' IN ROLE ${GROUP}`,
              ...sql,
            ]) {
              const done = run(owner, s);
              expect(done.ok, `${what}: ${done.out}`).toBe(true);
            }
            const env = {
              DATABASE_URL: url ?? urlFor(server, LOGIN, LOGIN, "d"),
              ...(url === superuser ? {} : { MIGRATOR_DATABASE_URL: owner }),
              PORT: String(await freePort()),
            };
            if (starts) {
              await startsAndIsBound(appDir, env, what);
              continue;
            }
            const { code, out } = refusal(appDir, env);
            expect(code, `${what}: ${out}`).toBe(1);
            expect(out, what).toContain(
              `DATABASE_URL signs in as "${url ? server.user : LOGIN}", which can change what this app never changes: ${TABLE} (UPDATE, DELETE)`,
            );
            expect(out).toContain("name the owner of the tables in MIGRATOR_DATABASE_URL");
          }
        } finally {
          reset();
        }
      });
    }, 900_000);
  },
);
