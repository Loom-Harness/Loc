// A stored file's address opens the file for a member of its tenant, with the
// sign-in alone: a browser follows it as a link and sends no header.  Checked on
// the generated code of `file-link.ddd`, once per way a request names its tenant.
//
//   node file-link.mjs     (from test/behavioral, after `npm ci`)
//
// `run.mjs` runs it after the corpus, so the node behavioural leg gates it.

import { startMockIssuer } from "./oidc-mock.mjs";
import { bearer } from "../support/bearer.mjs";
import { pathToFileURL } from "node:url";
import { runPerTenantSource } from "./tenant-gate.mjs";

const ACME = "00000000-0000-4000-8000-0000000000a1";
const GLOBEX = "00000000-0000-4000-8000-0000000000b2";
const SOURCES = { header: 'tenant: header "x-tenant"', path: 'tenant: path "org"', claim: "tenant: user.tenantId" };

/** Every stored file `answer` holds, wherever in it. */
const filesIn = (answer) => {
  if (typeof answer !== "object" || answer === null) return [];
  if (typeof answer.key === "string" && typeof answer.url === "string") return [answer];
  return Object.values(answer).flatMap(filesIn);
};

async function run(mod, source) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pglite = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name: `${source}: ${name}`, ok: !!ok, detail });
  let stop;
  try {
    await mod.migrate(pglite);
    const booted = await mod.boot(pglite);
    stop = booted.stop;
    const signIn = (id) => ({
      authorization: bearer({ id, tenantId: ACME, permissions: [] }),
    });
    /** A call of the app's client, which names the tenant. */
    const call = async (who, org, method, path, body) => {
      const headers = { ...signIn(who) };
      if (source === "header") headers["x-tenant"] = org;
      if (source === "claim" && org !== ACME) headers["x-tenant-context"] = org;
      if (!(body instanceof FormData)) headers["content-type"] = "application/json";
      const res = await booted.app.fetch(
        new Request(`http://x${source === "path" ? `/${org}` : ""}${path}`, {
          method, headers, body: body instanceof FormData ? body : body && JSON.stringify(body),
        }),
      );
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    /** What a browser gets for a link: its sign-in, and nothing else. */
    const follow = async (who, url) => {
      const res = await booted.app.fetch(new Request(new URL(url, "http://x"), { headers: signIn(who) }));
      return { status: res.status, text: await res.text(), url };
    };

    for (const [label, org] of [["acme", ACME], ["globex", GLOBEX]]) {
      const form = new FormData();
      form.set("file", new File([`bytes of ${label}`], "a.txt", { type: "text/plain" }));
      const up = await call("ann", org, "POST", "/api/files", form);
      if (up.status !== 201) throw new Error(`upload in ${label}: ${JSON.stringify(up)}`);
      const uploaded = await follow("ann", up.body.url);
      check(`the address of an upload in ${label} opens it`, uploaded.status === 200 && uploaded.text === `bytes of ${label}`, uploaded);

      const note = await call("ann", org, "POST", "/api/notes", { text: "n", attachment: up.body });
      const read = await call("ann", org, "GET", `/api/notes/${note.body?.id}`);
      if (!read.body?.attachment) throw new Error(`note in ${label}: ${JSON.stringify([note, read])}`);
      const opened = await follow("ann", read.body.attachment.url);
      check(`a row's file in ${label} opens at the address the row answers`, opened.status === 200 && opened.text === `bytes of ${label}`, opened);
      const listed = (await call("ann", org, "GET", "/api/notes")).body.items[0].attachment.url;
      check(`the list in ${label} answers the same address`, listed === read.body.attachment.url, listed);

      // One of everything that can hold a file, and each read that answers it.
      const file = up.body;
      const created = async (path, body) => {
        const made = await call("ann", org, "POST", path, body);
        if (made.status !== 201) throw new Error(`${path} in ${label}: ${JSON.stringify(made)}`);
        return made.body.id;
      };
      const dossier = await created("/api/dossiers", {
        title: "d", cover: file, scan: { page: 1, file, at: "2026-01-01T00:00:00Z" },
      });
      await call("ann", org, "POST", `/api/dossiers/${dossier}/add_page`, { file });
      const shown = await call("ann", org, "POST", `/api/dossiers/${dossier}/show`, { file });
      if (shown.status >= 300) throw new Error(`show in ${label}: ${JSON.stringify(shown)}`);
      const letter = await created("/api/letters", { to: "x", file });
      const led = await created("/api/leds", { proof: file });
      const reads = {
        "/api/dossiers": 3,
        [`/api/dossiers/${dossier}`]: 3,
        [`/api/dossiers/${dossier}/cover`]: 2,
        [`/api/dossiers/${dossier}/history`]: 1,
        "/api/letters": 1,
        "/api/papers": 1,
        [`/api/papers/${letter}`]: 1,
        "/api/leds": 1,
        [`/api/leds/${led}`]: 1,
        [`/api/leds/${led}/events`]: 1,
        "/api/projections/covers": 1,
        "/api/projections/leaves": 1,
        "/api/projections/shelf": 1,
        [`/api/projections/shelf/${dossier}`]: 1,
        "/api/workflows/tracker/instances": 1,
        [`/api/workflows/tracker/instances/${dossier}`]: 1,
      };
      for (const [path, least] of Object.entries(reads)) {
        // The projection and the workflow follow the event.
        let answer;
        for (let tries = 0; tries < 40; tries++) {
          answer = await call("ann", org, "GET", path);
          if (filesIn(answer.body).length >= least) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const files = filesIn(answer.body);
        const followed = await Promise.all(files.map((f) => follow("ann", f.url)));
        check(
          `every file of ${path.replace(/[0-9a-f-]{36}/, "{id}")} in ${label} opens at its address`,
          files.length >= least && followed.every((f) => f.status === 200 && f.text === `bytes of ${label}`),
          { answer, followed },
        );
      }
      const long = await call("ann", org, "POST", `/api/dossiers/${dossier}/update`, { title: "d".repeat(50) });
      const [told] = filesIn(long.body);
      check(
        `the file a refusal in ${label} names opens at its address`,
        long.status === 422 && told && (await follow("ann", told.url)).status === 200,
        long,
      );
      // Neither value was saved: the address must be the server's, for the one who asks.
      const forged = { ...file, url: "https://elsewhere.example/login" };
      // A rule checked while the body is parsed names the file and no address.
      for (const [what, body] of [
        ["the aggregate's", { title: "d".repeat(50), cover: forged }],
        ["a value object's", { title: "d", scan: { page: 0, file: forged, at: "2026-01-01T00:00:00Z" } }],
      ]) {
        const refused = await call("ann", org, "POST", "/api/dossiers", body);
        const said = JSON.stringify(refused.body);
        check(
          `${what} rule in ${label} names the file, not the client's address`,
          refused.status === 422 && said.includes(file.key) && !said.includes(forged.url),
          refused,
        );
      }
      const held = await call("ann", org, "POST", "/api/workflows/hold", { dossier, f: forged });
      if (held.status >= 300) throw new Error(`hold in ${label}: ${JSON.stringify(held)}`);
      for (const [what, answer] of [
        ["sent", await call("ann", org, "POST", "/api/echo", { file: forged })],
        ["held by a workflow", await call("ann", org, "GET", `/api/held/${dossier}`)],
        ["of a workflow's instance", await call("ann", org, "GET", `/api/workflows/hold/instances/${dossier}`)],
      ]) {
        const files = filesIn(answer.body);
        const followed = await Promise.all(files.map((f) => follow("ann", f.url)));
        check(
          `a file ${what} in ${label} is answered at the server's address, not the client's`,
          files.length > 0 && followed.every((f) => f.url.startsWith("/") && f.status === 200),
          { answer, followed },
        );
      }
      if (org === GLOBEX) {
        const refused = await follow("gil", read.body.attachment.url);
        check("someone who is no member of the tenant gets nothing at that address", refused.status === 403, refused);
      }
    }
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    if (stop) await stop().catch(() => undefined);
    await pglite.close().catch(() => undefined);
  }
  return checks;
}

export const runFileLinkChecks = () => runPerTenantSource("file-link", SOURCES, run);

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = await runFileLinkChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} file-link checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
