// What a consumer takes from a broker envelope about who sent it, on the
// generated code of `envelope-sender.ddd`: the envelope names the sending
// tenant; `causedby` is taken only when that is the event's own tenant, and an
// envelope that names none is logged and gives no user.
//
//   node envelope-sender.mjs      (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";

function entrySource(deplDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { bearer } from ${JSON.stringify(join(REPO, "test/support/bearer.mjs"))};
import * as schema from ${J(join(deplDir, "host/schema.ts"))};
import { bootApp } from ${J(join(deplDir, "host/boot.ts"))};
import { createInProcessTransport } from ${J(join(deplDir, "host/channels.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

export async function run() {
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  let stop = async () => {};
  try {
    ${applyMigrationsStmt(deplDir)}
    const inner = createInProcessTransport();
    const sent = [];
    const broker = { ...inner, publish: async (address, envelope) => { sent.push({ address, envelope }); await inner.publish(address, envelope); } };
    process.env.SCRAPE_TOKEN = "scrape";
    const booted = await bootApp(drizzle(pglite, { schema }), { channelTransport: () => broker });
    stop = booted.stop;
    const q = async (sql) => (await pglite.query(sql)).rows;
    const claims = { id: "ann", tenantId: "${TENANT}", role: "admin" };
    const call = async (path, body) => {
      const r = await booted.app.fetch(new Request("http://x/api" + path, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: bearer(claims) },
        body: JSON.stringify(body ?? {}),
      }));
      const text = await r.text();
      if (r.status >= 300) throw new Error("POST " + path + " → " + r.status + " " + text);
      return text ? JSON.parse(text) : null;
    };
    const notes = async () => q("select created_by from sales.notes order by ctid");
    const until = async (n) => { for (let i = 0; i < 500 && (await notes()).length < n; i++) await sleep(20); };
    const { id } = await call("/orders", { label: "o" });
    await call("/orders/" + id + "/place");
    await until(1);
    const first = sent.find((s) => s.envelope.type === "Sales.Placed");
    check("the envelope names the sending tenant", first?.envelope.sentfrom === "${TENANT}" && first.envelope.tenantid === "${TENANT}", first?.envelope);
    check("within one tenant the user who caused it is taken", (await notes())[0]?.created_by === "ann", await notes());

    // The same envelope, redelivered under new ids with the sender altered.
    const replay = async (n, change) => {
      const envelope = { ...first.envelope, id: "replay-" + n, data: { ...first.envelope.data }, ...change };
      if (change.sentfrom === undefined && "sentfrom" in change) delete envelope.sentfrom;
      await inner.publish(first.address, envelope);
      await until(n + 1);
      return (await notes())[n]?.created_by;
    };
    check("an envelope that names no sender gives no user", (await replay(1, { sentfrom: undefined })) !== "ann", await notes());
    check("one sent from another tenant gives no user", (await replay(2, { sentfrom: "${OTHER}" })) !== "ann", await notes());
    // What the reactions raise passes the sender on, the unknown one included.
    for (let i = 0; i < 100 && sent.filter((s) => s.envelope.type === "Sales.Echoed").length < 3; i++) await sleep(20);
    const onward = sent.filter((s) => s.envelope.type === "Sales.Echoed").map((s) => s.envelope.sentfrom ?? "none").sort();
    check("an unknown sender stays unknown one hop on", J(onward) === J(["${TENANT}", "${OTHER}", "none"].sort()), onward);
    await replay(3, { sentfrom: undefined });
    check("every reaction ran", (await notes()).length === 4, await notes());
    const scrape = async () => await (await booted.app.fetch(new Request("http://x/metrics", { headers: { authorization: "Bearer scrape" } }))).text();
    const counted = /domain_faults_total\\{kind="envelope_sender_unknown"\\} 4/;
    // The last replay's reaction raises an event of its own, counted after the note is there.
    let metrics = await scrape();
    for (let i = 0; i < 100 && !counted.test(metrics); i++) { await sleep(20); metrics = await scrape(); }
    // Two replays, and what their reactions raised.
    check("each envelope with no sender is counted", counted.test(metrics), metrics.split("\\n").filter((l) => l.startsWith("domain_faults")));
  } finally {
    await stop();
    await pglite.close();
  }
  return checks;
}
`;
}
export async function runEnvelopeSenderChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-envelope-sender-"));
  const workDir = join(HERE, ".work", "envelope-sender");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "envelope-sender.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const deplDir = join(genDir, "d");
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
  await startMockIssuer();
  const checks = await runEnvelopeSenderChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} envelope-sender checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
