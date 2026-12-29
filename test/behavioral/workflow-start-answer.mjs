// What a second start of a workflow instance answers, on the generated node
// code of the `workflow-start-once` corpus fixture against PGlite: what a
// `test e2e` block cannot read or send.
//
//   node workflow-start-answer.mjs        (from test/behavioral, after `npm ci`)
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

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { createApp } from ${J(join(deplDir, "host/app.ts"))};

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${applyMigrationsStmt(deplDir)}
    const app = createApp(drizzle(pglite, { schema }));
    const post = async (path, body, headers = {}) => {
      const r = await app.fetch(new Request("http://x/api" + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }));
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    const order = (await post("/orders", { ref: "a" })).body.id;
    const key = { "idempotency-key": "start-1" };
    const first = await post("/workflows/fulfil", { order, label: "x" }, key);
    const repeat = await post("/workflows/fulfil", { order, label: "x" }, key);
    check("a repeat under the same Idempotency-Key gets the stored answer", first.status === 204 && repeat.status === 204, { first, repeat });
    const refused = await post("/workflows/fulfil", { order, label: "" });
    check("a start its own gate refuses says nothing about the instance", refused.status !== 409 && refused.body.code !== "problem.workflow-already-started", refused);
    const inBlock = await post("/workflows/fulfil", { order, label: "secret" });
    check("a gate inside a block runs before the refusal too", inBlock.status !== 409, inBlock);
    const sent = await post("/workflows/kickoff", { order });
    check("a refused send names no key", sent.status === 409 && sent.body.code === "problem.workflow-already-started" && !sent.body.detail.includes(order), sent);
    const second = await post("/workflows/fulfil", { order, label: "x" });
    check("a second start has its own problem code", second.status === 409 && second.body.code === "problem.workflow-already-started" && second.body.detail.includes("Fulfil") && second.body.detail.includes(order), second);
  } finally {
    await pglite.close();
  }
  return checks;
}
`;
}

export async function runWorkflowStartAnswerChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-start-answer-"));
  const workDir = join(HERE, ".work", "workflow-start-answer");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(genDir, "system.ddd");
    writeFileSync(src, readFileSync(join(REPO, "test/fixtures/corpus/workflow-start-once.ddd"), "utf8").replace("__PLATFORM__", "node"));
    const out = join(genDir, "out");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", out], { stdio: "pipe" });
    const deplDir = join(out, "d");
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(deplDir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runWorkflowStartAnswerChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} start-answer checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
