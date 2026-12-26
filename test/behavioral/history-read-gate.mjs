// Who may read a row's history (docs/audit.md → "Who may read the trail"),
// checked on the generated node apps against PGlite.
//
// A row's history is `AuditEntry` rows, so `policy { read AuditEntry requires … }`
// decides who reads it, on every door to them.  `history-read-gate.ddd` declares
// the line and `history-read-gate-closed.ddd` does not:
//
//   refused     a caller the line refuses gets 403 and no value, from the derived
//               route and from a query handler that reads `history(id)`
//   admitted    a caller it admits reads the entries on both
//   recorded    that caller reads every value as recorded, also of a field the row
//               itself hides from them (`mask unless`, `sensitive(…)`, inside a
//               value object); an `internal` field is in no entry
//   no line     with no such line both doors refuse everyone, as every read of the
//               store does; the row itself is still served
//   before      a refusal comes before the row is looked up, so it does not tell
//               whether the row exists
//
// Not a corpus `test e2e`: it asserts what a refusal's body must not hold.
//
//   node history-read-gate.mjs        (from test/behavioral, after `npm ci`)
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

/** Boot the app and hand \`fn\` a caller-bound request function. */
export async function withApp(fn) {
  const pg = new PGlite();
  const db = drizzle(pg, { schema });
  ${applyMigrationsStmt(dir, "pg")}
  const booted = await bootApp(db, { infra: "in-process" });
  try {
    return await fn(async (role, method, path, body) => {
      const r = await booted.app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", authorization: bearer({ id: "u-" + role, role }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      const text = await r.text();
      return { status: r.status, text, body: text ? JSON.parse(text) : null };
    });
  } finally {
    await booted.stop();
    await pg.close();
  }
}
`;
}

async function ledger(send, check) {
  const values = (n) => ({ label: `LABEL-${n}`, pin: `PIN-${n}`, email: `EMAIL-${n}`, contact: { city: "Bern", phone: `PHONE-${n}` } });
  const id = (await send("clerk", "POST", "/api/accounts", values(1))).body.id;
  await send("clerk", "POST", `/api/accounts/${id}/update`, values(2));
  const row = await send("auditor", "GET", `/api/accounts/${id}`);
  check("recorded: the row itself hides the masked fields from the auditor",
    row.status === 200 && row.body.pin === null && row.body.email === null && row.body.contact === null, row);
  for (const path of [`/api/accounts/${id}/history`, `/api/account-trail?account=${id}`]) {
    const door = path.includes("trail") ? "handler" : "route";
    const no = await send("clerk", "GET", path);
    check(`refused: the ${door} answers a caller the policy refuses 403 and no value`,
      no.status === 403 && !/LABEL|PIN|EMAIL|PHONE|u-clerk/.test(no.text), no);
    const yes = await send("auditor", "GET", path);
    check(`admitted: the ${door} answers a caller the policy admits both entries`,
      yes.status === 200 && yes.body.total === 2 && yes.body.items.length === 2 && yes.text.includes("LABEL-1") && yes.text.includes("LABEL-2"), yes);
    const change = (field) => yes.body?.items?.[1]?.changes.find((c) => c.field === field);
    check(`recorded: the ${door} shows a masked and a sensitive value as recorded, nested ones too`,
      change("pin")?.before === "PIN-1" && change("pin")?.after === "PIN-2" && change("email")?.after === "EMAIL-2" &&
        change("contact")?.before.phone === "PHONE-1" && change("contact")?.after.phone === "PHONE-2", yes.body?.items?.[1]);
    check(`recorded: the ${door} shows no internal field`, !/INTERNAL|"note"/.test(yes.text), yes);
  }
  const gone = await send("clerk", "GET", "/api/accounts/00000000-0000-4000-8000-000000000000/history");
  check("before: a refused caller is not told that the row is absent", gone.status === 403, gone);
}

async function vault(send, check) {
  const id = (await send("auditor", "POST", "/api/boxes", { label: "LABEL-1" })).body.id;
  const row = await send("auditor", "GET", `/api/boxes/${id}`);
  check("no line: the row itself is served", row.status === 200 && row.body.label === "LABEL-1", row);
  for (const path of [`/api/boxes/${id}/history`, `/api/box-trail?box=${id}`]) {
    const r = await send("auditor", "GET", path);
    check(`no line: the ${path.includes("trail") ? "handler" : "route"} refuses everyone`,
      r.status === 403 && !r.text.includes("LABEL"), r);
  }
}

/** Generate each model, bundle its app, run the checks; returns the checks. */
export async function runHistoryReadGateChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-history-read-gate-"));
  const workDir = join(HERE, ".work", "history-read-gate");
  mkdirSync(workDir, { recursive: true });
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    process.env.LOG_LEVEL ??= "silent";
    for (const [model, name, run] of [["history-read-gate", "ledger", ledger], ["history-read-gate-closed", "vault", vault]]) {
      const out = join(genDir, name);
      execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, `${model}.ddd`), "-o", out], { stdio: "pipe" });
      const entry = join(workDir, `${name}.mts`);
      const bundle = join(workDir, `${name}-${Date.now()}.mjs`);
      writeFileSync(entry, entrySource(join(out, name)));
      await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
      const { withApp } = await import(pathToFileURL(bundle).href);
      await withApp((send) => run(send, check)).catch((err) => check(`${name}: harness`, false, err instanceof Error ? err.stack : String(err)));
    }
    return checks;
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runHistoryReadGateChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} history-read-gate checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
