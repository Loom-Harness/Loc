// What a read gate refuses does not reach the same caller through the event
// stream, checked on the generated code of `realtime-gate.ddd`: an agent and a
// clerk each stream `/api/realtime/events`; the events of a gated aggregate and
// of a gated workflow reach the agent only, an ungated one reaches both.  The
// completion notice of a folded projection is under the same rule.
//
//   node realtime-gate.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
import { bearer } from "../support/bearer.mjs";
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const claimsOf = (role) =>
  bearer({ id: "00000000-0000-4000-8000-0000000000a1", role });

/** A browser signed in with `role`: the frames it has read, by event type. */
async function browser(app, role, onNotice) {
  const abort = new AbortController();
  const res = await app.fetch(
    new Request("http://x/api/realtime/events", {
      signal: abort.signal,
      headers: role ? { authorization: claimsOf(role) } : {},
    }),
  );
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const state = { status: res.status, seen: {}, data: {} };
  let text = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      text += decoder.decode(value, { stream: true });
      const seen = {};
      const lines = text.split("\n");
      for (const [i, l] of lines.entries()) {
        if (!l.startsWith("event: ") || l === "event: ping") continue;
        const sent = lines.slice(i + 1, i + 3).find((d) => d.startsWith("data: {") && d.endsWith("}"));
        if (sent) state.data[l.slice(7)] = JSON.parse(sent.slice(6));
        seen[l.slice(7)] = (seen[l.slice(7)] ?? 0) + 1;
      }
      state.seen = seen;
      if (onNotice && seen["OrderBoard.updated"] && state.rowAtNotice === undefined) {
        state.rowAtNotice = null;
        state.rowAtNotice = await onNotice();
      }
    }
  })();
  return {
    state,
    close: () => {
      abort.abort();
      void reader.cancel().catch(() => undefined);
    },
  };
}

async function run(mod) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const browsers = [];
  let stop;
  try {
    await mod.migrate(pglite);
    const booted = await mod.boot(pglite);
    stop = booted.stop;
    const post = async (path, body) => {
      const r = await booted.app.fetch(
        new Request("http://x" + path, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: claimsOf("agent") },
          body: JSON.stringify(body ?? {}),
        }),
      );
      const t = await r.text();
      if (r.status >= 300) throw new Error(`POST ${path} → ${r.status} ${t}`);
      return t ? JSON.parse(t) : null;
    };
    const agent = await browser(booted.app, "agent", async () => {
      const r = await booted.app.fetch(
        new Request("http://x/api/order-board", { headers: { authorization: claimsOf("agent") } }),
      );
      return r.ok ? (await r.json()).items[0]?.placed : r.status;
    });
    const clerk = await browser(booted.app, "clerk");
    const visitor = await browser(booted.app);
    browsers.push(agent, clerk, visitor);
    const listing = await post("/api/listings", { title: "Room 4" });
    await post(`/api/listings/${listing.id}/retitle`);
    await post("/api/praise", { listing: listing.id });
    const order = await post("/api/orders", { code: "O-1" });
    await post(`/api/orders/${order.id}/place`);
    await post("/api/workflows/review", { orderId: order.id });
    // Started by a command (before the order is placed again), then moved on by
    // the event: two notices.
    await post("/api/workflows/shipment", { orderId: order.id });
    await post(`/api/orders/${order.id}/place`);
    const note = await post("/api/notes", { text: "hi" });
    await post(`/api/notes/${note.id}/file`);
    await post(`/api/notes/${note.id}/touch`);
    await post("/api/workflows/followup", { noteId: note.id });
    for (let i = 0; i < 200 && !(clerk.state.seen.NoteTouched && agent.state.seen.OrderReviewed); i += 1)
      await sleep(20);
    await sleep(200);
    check(
      "a caller the gate admits receives the gated events",
      agent.state.status === 200 && agent.state.seen.OrderPlaced === 2 && agent.state.seen.OrderReviewed === 1,
      { agent: agent.state },
    );
    check(
      "a caller the gate refuses receives none of them",
      clerk.state.status === 200 && !clerk.state.seen.OrderPlaced && !clerk.state.seen.OrderReviewed,
      { clerk: clerk.state },
    );
    check(
      "the notice of a gated fold reaches the admitted caller only",
      agent.state.seen["OrderBoard.updated"] === 2 && !clerk.state.seen["OrderBoard.updated"],
      { agent: agent.state, clerk: clerk.state },
    );
    check(
      "the notice of an ungated fold reaches both",
      agent.state.seen["NoteBoard.updated"] === 1 && clerk.state.seen["NoteBoard.updated"] === 1,
      { agent: agent.state, clerk: clerk.state },
    );
    check(
      "a gated workflow's notice reaches the admitted caller only, from the start and the event",
      agent.state.seen["Shipment.updated"] === 2 && !clerk.state.seen["Shipment.updated"],
      { agent: agent.state, clerk: clerk.state },
    );
    check(
      "an ungated workflow's notice reaches both",
      agent.state.seen["Followup.updated"] === 1 && clerk.state.seen["Followup.updated"] === 1,
      { agent: agent.state, clerk: clerk.state },
    );
    check(
      "a notice arrives after the row it names is readable",
      agent.state.rowAtNotice >= 1,
      { agent: agent.state },
    );
    check(
      "a visitor hears of the public aggregate's change, by its id and nothing else",
      visitor.state.status === 200 &&
        JSON.stringify(visitor.state.data.ListingChanged) === JSON.stringify({ type: "ListingChanged", listing: listing.id }),
      { visitor: visitor.state },
    );
    check(
      "a visitor hears of nothing else, an event a gated handler raises included",
      agent.state.seen.ListingPraised === 1 && Object.keys(visitor.state.seen).join() === "ListingChanged",
      { visitor: visitor.state },
    );
    check(
      "a signed-in caller receives the public event with its payload",
      agent.state.data.ListingChanged?.title === "Room 4" && clerk.state.data.ListingChanged?.title === "Room 4",
      { agent: agent.state, clerk: clerk.state },
    );
    check(
      "an ungated event reaches both",
      agent.state.seen.NoteTouched === 1 && clerk.state.seen.NoteTouched === 1,
      { agent: agent.state, clerk: clerk.state },
    );
    check(
      "a durable event no listener hears reaches the browsers",
      agent.state.seen.NoteFiled === 1 && clerk.state.seen.NoteFiled === 1,
      { agent: agent.state, clerk: clerk.state },
    );
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    for (const br of browsers) br.close();
    if (stop) await stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runRealtimeGateChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-realtime-gate-"));
  const workDir = join(HERE, ".work", "realtime-gate");
  mkdirSync(workDir, { recursive: true });
  try {
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "realtime-gate.ddd"), "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "app.mts");
    writeFileSync(entry, appSource(join(genDir, "d")));
    process.env.LOG_LEVEL ??= "silent";
    const bundle = join(workDir, `app-${Date.now()}.mjs`);
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    return await run(await import(pathToFileURL(bundle).href));
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runRealtimeGateChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} realtime-gate checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
