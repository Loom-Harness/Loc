// Who is answered a file, checked on the generated node code of
// `file-access.ddd` over HTTP against PGlite.  A `test e2e` block cannot upload.
//
//   holder       a file is found held wherever the row stores it: a column, a
//                list, a value object, a part, a part of a part, one JSON
//                document, a JSON column of parts, an event
//   not-held     a key written into a text field holds nothing
//   attach       every storage shape refuses a key the writer may not read,
//                and stores nothing
//   kept         a row keeps the key it holds through an update by someone else
//
//   node file-access.mjs        (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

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
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { createApp } from ${J(join(dir, "host/app.ts"))};
import { registerDevStubVerifier } from ${J(join(dir, "platform/auth/dev-stub.ts"))};

const ann = { id: "ann", tenantId: "acme", role: "hr", cleared: true };
const annStaff = { ...ann, role: "staff", cleared: false };
const bo = { id: "bo", tenantId: "acme", role: "hr", cleared: true };
const gus = { id: "gus", tenantId: "globex", role: "hr", cleared: true };

export async function run() {
  const db = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    ${applyMigrationsStmt(dir, "db")}
    registerDevStubVerifier(true);
    const app = createApp(drizzle(db, { schema }));
    const claims = (user) => ({ "x-dev-claims": Buffer.from(JSON.stringify(user)).toString("base64") });
    const send = async (user, method, path, body) => {
      const res = await app.fetch(new Request("http://x" + path, {
        method, headers: { ...claims(user), "content-type": "application/json" }, body: JSON.stringify(body),
      }));
      const text = await res.text();
      return { status: res.status, body: text === "" ? null : JSON.parse(text) };
    };
    const upload = async (user) => {
      const form = new FormData();
      form.set("file", new Blob(["bytes"], { type: "text/plain" }), "a.txt");
      const res = await app.fetch(new Request("http://x/files", { method: "POST", headers: claims(user), body: form }));
      return await res.json();
    };
    const download = async (user, file) =>
      (await app.fetch(new Request("http://x/files/" + encodeURIComponent(file.key), { headers: claims(user) }))).status;
    const create = async (user, path, body) => {
      const res = await send(user, "POST", path, body);
      if (res.status !== 201) throw new Error("create " + path + ": " + JSON.stringify(res));
      return res.body.id;
    };
    /** The uploader reads an unattached file in any role; once a row holds it, only as hr. */
    const holds = async (where, attach) => {
      const file = await upload(ann);
      const before = await download(annStaff, file);
      await attach(file);
      const after = { staff: await download(annStaff, file), hr: await download(ann, file) };
      check("holder: " + where, before === 200 && after.staff === 404 && after.hr === 200, { before, after });
    };

    const rel = await create(ann, "/api/rels", { title: "r", many: [], atts: [] });
    const relWith = (fields) => create(ann, "/api/rels", { title: "r", many: [], atts: [], ...fields });
    const act = async (path, body) => {
      const res = await send(ann, "POST", path, body);
      if (res.status !== 204) throw new Error(path + ": " + JSON.stringify(res));
    };
    const spare = await upload(ann);
    await holds("a column", (f) => relWith({ main: f }));
    await holds("a list of files", (f) => relWith({ many: [spare, f] }));
    await holds("a value object", (f) => relWith({ att: { note: "n", file: f } }));
    await holds("a list of value objects", (f) => relWith({ atts: [{ note: "n", file: spare }, { note: "n", file: f }] }));
    await holds("a part", (f) => act("/api/rels/" + rel + "/add_page", { scan: f, att: { note: "n", file: spare } }));
    await holds("a part's value object", (f) => act("/api/rels/" + rel + "/add_page", { scan: spare, att: { note: "n", file: f } }));
    await holds("a part of a part", async (f) => {
      const page = (await db.query("select id from work.pages limit 1")).rows[0].id;
      await db.query("insert into work.notes (id, page_id, body) values (gen_random_uuid(), $1, $2)", [page, f]);
    });

    const doc = await create(ann, "/api/docs", { title: "d" });
    await holds("a document's field", (f) => create(ann, "/api/docs", { title: "d", body: f }));
    await holds("a document's value object", (f) => create(ann, "/api/docs", { title: "d", att: { note: "n", file: f } }));
    await holds("a document's part", (f) => act("/api/docs/" + doc + "/add_page", { scan: f }));

    const emb = await create(ann, "/api/embs", { title: "e" });
    await holds("an embedded aggregate's column", (f) => create(ann, "/api/embs", { title: "e", body: f }));
    await holds("an embedded part", (f) => act("/api/embs/" + emb + "/add_page", { scan: f }));

    const led = await create(ann, "/api/leds", { title: "l", proof: spare });
    await holds("a creating event", (f) => create(ann, "/api/leds", { title: "l", proof: f }));
    await holds("a later event", (f) => act("/api/leds/" + led + "/swap", { other: f }));

    for (const [shape, path, body] of [
      ["table", "/api/rels", (t) => ({ title: t, many: [], atts: [] })],
      ["document", "/api/docs", (t) => ({ title: t })],
      ["embedded", "/api/embs", (t) => ({ title: t })],
      ["event", "/api/leds", (t) => ({ title: t, proof: spare })],
    ]) {
      const file = await upload(ann);
      await create(ann, path, body("see " + file.key));
      const staff = await download(annStaff, file);
      check("not-held: a key in a " + shape + " row's text", staff === 200, { staff });
    }

    for (const [shape, path, body] of [
      ["table", "/api/rels", (f) => ({ title: "x", many: [], atts: [], main: f })],
      ["document", "/api/docs", (f) => ({ title: "x", body: f })],
      ["embedded", "/api/embs", (f) => ({ title: "x", body: f })],
      ["event", "/api/leds", (f) => ({ title: "x", proof: f })],
    ]) {
      const count = async () => (await send(bo, "GET", path)).body;
      const before = JSON.stringify(await count());
      const answers = [];
      const foreign = await upload(gus);
      const private_ = await upload(bo);
      for (const f of [foreign, private_, { ...spare, key: spare.key.slice(0, -1) + (spare.key.endsWith("0") ? "1" : "0") }]) {
        answers.push((await send(ann, "POST", path, body(f))).status);
      }
      const after = JSON.stringify(await count());
      check("attach: a " + shape + " row takes no key from another tenant, another uploader or nobody",
        answers.every((s) => s >= 400 && s < 500) && before === after, { answers });
    }

    const kept = await upload(bo);
    const row = await create(bo, "/api/rels", { title: "k", many: [], atts: [], main: kept });
    const update = await send(ann, "POST", "/api/rels/" + row + "/update", { title: "k2", many: [], atts: [], main: kept });
    const gone = await send(ann, "GET", "/api/rels/" + row);
    check("kept: another writer's update keeps the row's key",
      update.status === 204 && gone.body?.title === "k2" && gone.body?.main?.key === kept.key, { update, gone });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await db.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runFileAccessChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-files-"));
  const workDir = join(HERE, ".work", "file-access");
  mkdirSync(workDir, { recursive: true });
  const filesDir = process.env.FILES_DIR;
  process.env.FILES_DIR = join(genDir, "uploads");
  try {
    const src = join(HERE, "file-access.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    writeFileSync(entry, entrySource(join(genDir, "api")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    if (filesDir === undefined) delete process.env.FILES_DIR;
    else process.env.FILES_DIR = filesDir;
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runFileAccessChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} file-access checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
