// The routes of named workflow creates (`named-starts.ddd`), on the generated
// node code over PGlite: each start runs its own create, a failing one writes
// nothing, and the served OpenAPI agrees with the reference document.
//
//   node named-starts.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

function entrySource(deplDir, reference) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};

export async function run() {
  const pglite = new PGlite();
  let booted;
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const token = process.env.SCRAPE_TOKEN;
  process.env.SCRAPE_TOKEN = "named-starts";
  try {
    const db = drizzle(pglite, { schema });
    ${applyMigrationsStmt(deplDir)}
    booted = await bootApp(db);
    const app = booted.app;
    const send = (method, path, body) =>
      app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", authorization: "Bearer named-starts" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
    const id = (await (await send("POST", "/api/items", { name: "bolt", qty: 0 })).json()).id;
    const qty = async () => (await (await send("GET", "/api/items/" + id)).json()).qty;
    const start = async (name, path, body, status, after) => {
      const r = await send("POST", "/api/workflows/" + path, body);
      const text = await r.text();
      const now = await qty();
      check(name, r.status === status && now === after, { status: r.status, qty: now, body: text });
      return text;
    };
    await start("the unnamed create serves the workflow's own path", "restock", { itemId: id }, 204, 1);
    await start("a named create runs its own body", "restock/restock",
      { itemId: id, amount: { units: 7 }, why: "Manual" }, 204, 7);
    await start("its precondition refuses the call", "restock/restock",
      { itemId: id, amount: { units: 8 }, why: "Audit" }, 422, 7);
    const ok = await start("a named create answers its declared result", "restock/fill",
      { itemId: id, to: 40 }, 200, 40);
    check("the result is the tagged success arm", JSON.parse(ok).type === "int" && JSON.parse(ok).value === 40, ok);
    await start("an error arm answers its status and writes nothing", "restock/fill",
      { itemId: id, to: 500 }, 409, 40);
    await start("a named create beside an event starter is routed", "watch/poke", { item: id }, 204, 9);

    const settled = await start("a named create answers from its branch's own let", "restock/settle",
      { itemId: id }, 200, 9);
    check("the branch answers the live quantity", JSON.parse(settled).value === 9, settled);
    await start("its other branch answers the declared error", "restock/settle",
      { itemId: "01900000-0000-7000-8000-000000000000" }, 409, 9);
    await start("an event-sourced workflow's own start opens its stream", "tally", { item: id }, 204, 9);
    const total = async (of) => (await (await send("GET", "/api/workflows/tally/instances/" + of)).json()).total;
    const other = "01900000-0000-7000-8000-000000000001";
    await start("a named start opens another instance's stream", "tally/recount", { item: other, n: 4 }, 204, 9);
    await start("a named start of an instance that has started is refused", "tally/recount", { item: id, n: 4 }, 409, 9);
    const totals = [await total(id), await total(other)];
    check("each instance folds what its one start emitted", totals.join() === "1,4", totals);

    const served = await (await send("GET", "/openapi.json")).json();
    const reference = ${J(reference)};
    const starts = (doc) => Object.entries(doc.paths)
      .filter(([, item]) => item.post?.tags?.includes("workflows"))
      .map(([path, item]) => [path, item.post.operationId,
        item.post.requestBody.content["application/json"].schema.$ref, Object.keys(item.post.responses).sort()])
      .sort();
    check("served and reference OpenAPI publish the same starts",
      starts(served).length === 7 && JSON.stringify(starts(served)) === JSON.stringify(starts(reference)),
      { served: starts(served), reference: starts(reference) });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    if (token === undefined) delete process.env.SCRAPE_TOKEN;
    else process.env.SCRAPE_TOKEN = token;
    await booted?.stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runNamedStartChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-named-starts-"));
  const workDir = join(HERE, ".work", "named-starts");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "named-starts.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
    const reference = JSON.parse(readFileSync(join(genDir, "contracts", "d.openapi.json"), "utf8"));
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir, reference));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runNamedStartChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} named-start checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
