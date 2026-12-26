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
