// A `sensitive(…)` value below the top of an aggregate, checked on the generated
// node app against PGlite.
//
// `nested-sensitive.ddd` holds one in a value object, in a value object inside
// it, in a list of value objects and in a contained part, beside one of the
// aggregate's own.  Every such value the checks write is a marker, so an answer
// that carries one is found by looking for it:
//
//   masked      a caller the masks refuse finds no marker in a read
//   pushed      a browser push leaves out the `internal` event field that holds one
//
// What the history shows is `history-read-gate.mjs`'s.
//
// Not a corpus `test e2e`: what a stream pushes is outside that vocabulary.
//
//   node nested-sensitive.mjs        (from test/behavioral, after `npm ci`)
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

function entrySource(dir) {
  return `
${MIGRATOR_IMPORT}
import { bearer } from ${J(join(REPO, "test/support/bearer.mjs"))};
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { bootApp } from ${J(join(dir, "host/boot.ts"))};

const ORG = "a0000000-0000-4000-8000-000000000001";
const claims = (id, role) => bearer({ id, tenantId: ORG, role });
/** Every tagged value is one of these; a number counts only whole, since a
 *  random id holds any digits. */
const MARK = /MARK-|\\b77\\d{4}\\b/;
const contact = (n, city = "Bern") => ({ city, phone: "MARK-phone-" + n, rank: 770000 + n, home: { zip: "3000", street: "MARK-street-" + n } });

export async function run() {
  const pg = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let booted;
  try {
    const db = drizzle(pg, { schema });
    ${applyMigrationsStmt(dir, "pg")}
    booted = await bootApp(db, { infra: "in-process" });
    const call = (who, method, path, body) => booted.app.fetch(new Request("http://x" + path, {
      method,
      headers: { "content-type": "application/json", authorization: who },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const send = async (...args) => {
      const r = await call(...args);
      const text = await r.text();
      if (r.status >= 300) throw new Error(args[1] + " " + args[2] + " → " + r.status + " " + text);
      return { text, body: text ? JSON.parse(text) : null };
    };
    const admin = claims("ada", "admin");
    const clerk = claims("carl", "clerk");

    const stream = (await call(clerk, "GET", "/api/realtime/events")).body.getReader();
    let pushed = "";
    void (async () => {
      for (;;) {
        const { done, value } = await stream.read();
        if (done) return;
        pushed += new TextDecoder().decode(value);
      }
    })().catch(() => {});

    // The refusal answers every caller alike, so it confirms no masked name.
    const told = await call(clerk, "POST", "/api/accounts", { label: "x", secretRank: 1, contact: contact(9), id: ORG, score: 1, others: [], nothing: 1 });
    const codes = Object.fromEntries((await told.json()).errors.map((e) => [e.pointer, e.code]));
    check("refused: a masked field reads as an unknown one", told.status === 422 && codes["/id"] === "field.read-only" && ["/score", "/others", "/nothing"].every((p) => codes[p] === "field.unknown"), codes);

    const visitor = await booted.app.fetch(new Request("http://x/api/signups", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@b", riskScore: 1, id: ORG }),
    }));
    const toVisitor = Object.fromEntries(((await visitor.json()).errors ?? []).map((e) => [e.pointer, e.code]));
    const asked = await booted.app.fetch(new Request("http://x/api/signups"));
    check("refused: a visitor is not told the fields of a record only a signed-in caller reads", asked.status === 401 && visitor.status === 422 && toVisitor["/riskScore"] === "field.unknown" && toVisitor["/id"] === "field.read-only", { read: asked.status, toVisitor });

    const id = (await send(admin, "POST", "/api/accounts", { label: "one", secretRank: 770900, contact: contact(1) })).body.id;
    const act = async (op, body) => {
      await new Promise((r) => setTimeout(r, 5));
      await send(admin, "POST", "/api/accounts/" + id + "/" + op, body ?? {});
    };
    await act("relabel", { to: "two" });
    await act("move", { to: contact(2, "Basel") });
    await act("also", { c: contact(4) });
    await act("note", { text: "seen", body: "MARK-body-5" });
    await act("rate");

    const answers = [];
    for (const path of ["/" + id, ""]) answers.push((await send(clerk, "GET", "/api/accounts" + path)).text);
    check("masked: a caller the masks refuse is answered no tagged value",
      answers.every((a) => a.includes("two") && !MARK.test(a)), answers);

    const end = Date.now() + 5000;
    while (!/Moved/.test(pushed) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    check("pushed: the event reaches the browser without the field that holds one",
      /Moved/.test(pushed) && pushed.includes(id) && !MARK.test(pushed) && !pushed.includes("contact"), pushed);
    await stream.cancel();
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await booted?.stop();
    await pg.close();
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runNestedSensitiveChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-nested-sensitive-"));
  const workDir = join(HERE, ".work", "nested-sensitive");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "nested-sensitive.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(genDir, "d")));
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
  const checks = await runNestedSensitiveChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} nested-sensitive checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
