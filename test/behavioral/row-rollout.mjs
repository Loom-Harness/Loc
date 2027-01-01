// One database through the versions of an app that turns `rowSecurity` on and off
// (docs/tenancy.md, "Row-level security"), on both node persistence adapters.  Each version
// is recorded in the migration chain, and starts on the data of the one before.
//
//   on       a tenant reads its row and another the one shared with it
//   failing  a version whose migration fails does not start, and the one that runs goes on
//   column   a version drops a column a policy reads
//   off      the policies are gone, and the rows are still there, to read and to write
//   on       as at first
//
//   DATABASE_URL=… node row-rollout.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { execFile, spawn } from "node:child_process";
import { cpSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { withAuthBlock } from "../../scripts/codemod-auth-block.mjs";
import { bearer, startTestIssuer } from "../support/bearer.mjs";
import { freshDatabase, probePort, query } from "./keyed-isolation.mjs";
import { reportChecks } from "./mikro-app.mjs";
import { stopServer, waitForPort } from "./proc.mjs";
import { asAppLogin } from "./row-security.mjs";
import { sourceOf } from "./row-shares.mjs";

const execute = promisify(execFile);
const CLI = fileURLToPath(new URL("../../bin/cli.js", import.meta.url));
const [A, B] = [1, 2].map((n) => `a0000000-0000-4000-8000-00000000000${n}`);

/** `source` with each edit made; an edit that finds nothing is a mistake here. */
const edited = (source, edits) =>
  edits.reduce((text, [find, put]) => {
    if (!text.includes(find)) throw new Error(`the model no longer holds ${find}`);
    return text.replaceAll(find, put);
  }, source);

const FAILING = [
  // Two tags of one word are stored.
  ["Tag is optimisticallyConcurrent has crud { word: string }", "Tag is optimisticallyConcurrent has crud { word: string  unique (word) }"],
  // So that the policies change as well.
  [/^ *allow write on Doc .*$/m.exec(sourceOf("mikroorm"))[0], ""],
];
const COLUMN = [
  [" and s.write\n", "\n"],
  ["        write: bool\n", ""],
  [", write: bool", ""],
  ["          write := write\n", ""],
];
const OFF = [["rowSecurity: on", "rowSecurity: off"]];

const run = async (databaseUrl, persistence) => {
  const results = [];
  const check = (label, ok, detail) => results.push({ name: `${persistence}: ${label}`, ok: !!ok, detail });
  const dir = mkdtempSync(join(tmpdir(), "loom-rollout-"));
  const model = join(dir, "main.ddd");
  const servers = [];
  let log = "";
  try {
    const url = await freshDatabase(databaseUrl, `rollout_${persistence}`);
    const env = { ...process.env, ...(await asAppLogin({ DATABASE_URL: url })), LOG_LEVEL: "info" };
    const first = withAuthBlock(sourceOf(persistence)).replace("__PLATFORM__", persistence === "mikroorm" ? "node { persistence: mikroorm }" : "node");

    /** Records and generates `source` as the version `name`, and starts it: the way to ask
     *  it, or why it did not start. */
    const start = async (name, source) => {
      writeFileSync(model, source);
      const said = await execute("node", [CLI, "migrate", "add", name, model, "--allow-destructive"]);
      await execute("node", [CLI, "generate", "system", model, "-o", join(dir, name)]);
      const app = join(dir, name, "d");
      if (servers.length === 0) {
        await execute("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: app });
        renameSync(join(app, "node_modules"), join(dir, "node_modules"));
      }
      symlinkSync(join(dir, "node_modules"), join(app, "node_modules"), "dir");
      const port = await probePort();
      const server = spawn("npm", ["run", "dev"], { cwd: app, stdio: "pipe", detached: true, env: { ...env, PORT: String(port) } });
      servers.push(server);
      let own = "";
      for (const out of [server.stdout, server.stderr]) out.on("data", (d) => { own += d; log += d; });
      const ended = new Promise((done) => server.once("exit", (code) => done({ code })));
      const over = await Promise.race([waitForPort(port, 90_000).then(() => undefined), ended]);
      const call = async (tenantId, method, path, body) => {
        const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
          method,
          headers: { "content-type": "application/json", authorization: bearer({ id: "ann", tenantId, role: "clerk" }) },
          signal: AbortSignal.timeout(20_000),
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await res.text();
        return { status: res.status, body: text === "" ? undefined : JSON.parse(text) };
      };
      const count = async (tenantId, path) => (await call(tenantId, "GET", path)).body?.items?.length;
      return { code: over?.code, said: said.stdout + said.stderr, call, log: () => own, stop: () => stopServer(server), sees: async () => [await count(A, "/docs"), await count(B, "/docs"), await count(A, "/tags")].join() };
    };
    const standing = async () =>
      (await query(url, "select (select count(*)::int from pg_policy) as policies, (select count(*)::int from pg_class where relrowsecurity) as tables"))[0];

    const one = await start("one", first);
    check("on: the migrator says which tables it closed", /row_security_turned_on/.test(one.log()) && /work\.docs/.test(one.log()), one.log().slice(0, 1500));
    for (const word of ["x", "x"]) await one.call(A, "POST", "/tags", { word });
    const doc = await one.call(A, "POST", "/docs", { title: "t", scan: null });
    const share = await one.call(A, "POST", "/doc_shares", { doc: doc.body?.id, grantee: B, write: true });
    check("on: each tenant reads its own rows and those shared with it", (await one.sees()) === "1,1,2", { sees: await one.sees(), doc, share });

    const chain = join(dir, "migrations");
    cpSync(chain, join(dir, "kept"), { recursive: true });
    const before = await standing();
    const bad = await start("bad", edited(first, FAILING));
    check("failing: a migration that fails keeps its version from starting", bad.code > 0, bad.log().slice(-500));
    const renamed = await one.call(B, "POST", `/docs/${doc.body?.id}/extend`, { text: "one" });
    check(
      "failing: the version that runs still reads and writes, its own rows and the shared one",
      (await one.sees()) === "1,1,2" && renamed.status < 300 && JSON.stringify(before) === JSON.stringify(await standing()),
      { sees: await one.sees(), renamed, before, after: await standing() },
    );
    await one.stop();
    rmSync(chain, { recursive: true });
    renameSync(join(dir, "kept"), chain);

    const second = edited(first, COLUMN);
    const column = await start("column", second);
    check("column: one that a policy read is dropped", column.code === undefined && (await column.sees()) === "1,1,2", column.log().slice(-1500));
    await column.stop();

    const off = await start("off", edited(second, OFF));
    const after = await standing();
    const added = await off.call(A, "POST", "/tags", { word: "y" });
    check(
      "off: no policy is left, and the rows are there to read and write",
      (await off.sees()) === "1,1,3" && added.status === 201 && after.policies === 0 && after.tables === 0,
      { sees: await off.sees(), added, after, log: off.log().slice(-800) },
    );
    await off.stop();

    const again = await start("again", second);
    const back = await standing();
    check("on again: `ddd migrate add` says to stop the running version", again.said.includes("loom.migration-row-security-on"), again.said);
    check("on again: as at first", (await again.sees()) === "1,1,3" && back.policies > 0 && back.tables === before.tables, { sees: await again.sees(), back });
  } catch (err) {
    check("harness", false, `${err instanceof Error ? err.stack : String(err)}\n${log.slice(-1500)}`);
  } finally {
    for (const server of servers) await stopServer(server);
    rmSync(dir, { recursive: true, force: true });
  }
  return results;
};

/** The checks on both adapters, over the Postgres at `databaseUrl`. */
export async function runRowRolloutChecks(databaseUrl) {
  return (await Promise.all(["drizzle", "mikroorm"].map((p) => run(databaseUrl, p)))).flat();
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  const issuer = await startTestIssuer();
  const ok = reportChecks(await runRowRolloutChecks(url));
  await issuer?.close?.();
  process.exit(ok ? 0 : 1);
}
