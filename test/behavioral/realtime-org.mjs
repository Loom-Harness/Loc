// The realtime room is keyed on the tenant the request operates in, checked on the
// generated code of `realtime-tenant.ddd` (`tenant: header`, so no home tenant): two
// members of two tenants each stream `/api/realtime/events`, and a note touched in
// one tenant reaches that tenant's browser only.  A room keyed on the token's tenant
// claim — the same for both callers — would deliver it to both.
//
//   node realtime-tenant.mjs     (from test/behavioral, after `npm ci`)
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
const ACME = "00000000-0000-4000-8000-0000000000a1";
const GLOBEX = "00000000-0000-4000-8000-0000000000b2";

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

/** The sign-in of a caller: both callers carry the SAME tenant claim. */
const claimsOf = (id) =>
  bearer({ id, tenantId: "00000000-0000-4000-8000-00000000017e", email: `${id}@x.test` });

/** A browser of `tenant` on the stream: counts the frames it reads per event type. */
async function browser(app, user, org) {
  const abort = new AbortController();
  const res = await app.fetch(
    new Request("http://x/api/realtime/events", {
      signal: abort.signal,
      headers: { authorization: claimsOf(user), "x-tenant": org },
    }),
  );
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const state = { frames: 0, notices: 0, notice: null, frame: null, status: res.status };
  let text = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      text += decoder.decode(value, { stream: true });
      const lines = text.split("\n");
      state.frames = lines.filter((l) => l === "event: NoteTouched").length;
      state.notices = lines.filter((l) => l === "event: ProductNotice").length;
      const touched = lines[lines.indexOf("event: NoteTouched") + 1];
      if (state.frames > 0 && touched?.startsWith("data: ")) state.frame = JSON.parse(touched.slice(6));
      const data = lines[lines.indexOf("event: ProductNotice") + 1];
      if (state.notices > 0 && data?.startsWith("data: ")) state.notice = JSON.parse(data.slice(6));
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
    const post = async (path, user, org, body) => {
      const r = await booted.app.fetch(
        new Request("http://x" + path, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: claimsOf(user),
            "x-tenant": org,
          },
          body: JSON.stringify(body ?? {}),
        }),
      );
      const t = await r.text();
      return { status: r.status, body: t ? JSON.parse(t) : null };
    };
    const onAcme = await browser(booted.app, "ann", ACME);
    const onGlobex = await browser(booted.app, "gil", GLOBEX);
    // eve is a member of Acme whom `read Note` refuses.
    const refused = await browser(booted.app, "eve", ACME);
    browsers.push(onAcme, onGlobex, refused);
    const made = await post("/api/notes", "ann", ACME, { text: "hello" });
    // A whole second and an unscaled amount, as below.
    await post(`/api/notes/${made.body.id}/touch`, "ann", ACME, {
      atTime: "2026-03-04T05:06:07Z",
      charge: "7.5",
    });
    for (let i = 0; i < 100 && onAcme.state.frames < 1; i += 1) await sleep(20);
    await sleep(150);
    check(
      "the browser of the org the note was touched in receives the event",
      onAcme.state.status === 200 && onAcme.state.frames === 1,
      { acme: onAcme.state },
    );
    check(
      "the browser of another org never receives it",
      onGlobex.state.status === 200 && onGlobex.state.frames === 0,
      { globex: onGlobex.state },
    );
    check(
      "a member the source's read gate refuses gets no frame",
      refused.state.status === 200 && refused.state.frames === 0,
      { eve: refused.state },
    );
    const noteRead = await (
      await booted.app.fetch(
        new Request(`http://x/api/notes/${made.body.id}`, {
          headers: { authorization: claimsOf("ann"), "x-tenant": ACME },
        }),
      )
    ).json();
    check(
      "a gated source's frame spells datetime and money as the read does, without its masked field",
      noteRead.fee === "7.5000" &&
        onAcme.state.frame?.fee === noteRead.fee &&
        onAcme.state.frame?.at === noteRead.at &&
        !("margin" in onAcme.state.frame),
      { frame: onAcme.state.frame, read: noteRead },
    );
    const product = await post("/api/products", "ann", ACME, { title: "Widget" });
    // A whole second and an unscaled amount: `JSON.stringify` of the domain
    // values would spell both differently from a read.
    await post(`/api/products/${product.body.id}/announce`, "ann", ACME, {
      text: "back in stock",
      atTime: "2026-01-02T03:04:05Z",
      charge: "12.5",
    });
    for (let i = 0; i < 100 && (onAcme.state.notices < 1 || onGlobex.state.notices < 1); i += 1)
      await sleep(20);
    await sleep(150);
    check(
      "an org-less event on a broadcast channel reaches every org's browser once",
      onAcme.state.notices === 1 && onGlobex.state.notices === 1,
      { acme: onAcme.state, globex: onGlobex.state },
    );
    const read = await booted.app.fetch(
      new Request(`http://x/api/products/${product.body.id}`, {
        headers: { authorization: claimsOf("ann"), "x-tenant": ACME },
      }),
    );
    const row = await read.json();
    const spelled = (o) => ({ at: o?.at, fee: o?.fee, price: o?.price });
    check(
      "a frame spells datetime and money as the REST read does",
      row.fee === "12.5000" &&
        row.at === "2026-01-02T03:04:05Z" &&
        JSON.stringify(spelled(onAcme.state.notice)) === JSON.stringify(spelled(row)),
      { frame: onAcme.state.notice, read: row },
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
export async function runRealtimeOrgChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-realtime-org-"));
  const workDir = join(HERE, ".work", "realtime-org");
  mkdirSync(workDir, { recursive: true });
  try {
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", join(HERE, "realtime-org.ddd"), "-o", genDir], { stdio: "pipe" });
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
  const checks = await runRealtimeOrgChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} realtime-org checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
