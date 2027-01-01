// What a purge of a closed tenant leaves, on the generated node app over PGlite: only the
// tables of `LEFT_BY_PURGE` still name the tenant.  `test/behavioral/ops-jobs.mjs` runs the
// job itself nightly, on a real Postgres and on both adapters; a new way for a row to name
// its tenant shows here first.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadMigratableSource } from "../../src/api/evolve.js";
import { createFastHost } from "../../src/cli/fast/host.js";
import { emissionFromLoom } from "../_helpers/generate.js";
import { LEFT_BY_PURGE } from "../behavioral/left-by-purge.mjs";

const A1 = "a0000000-0000-4000-8000-000000000001";
const B1 = "b0000000-0000-4000-8000-000000000001";
const ANN = `{ id: "ann", tenantId: "${A1}", email: "ann@x.test", staff: false }`;
const SAM = `{ id: "sam", tenantId: "${B1}", email: "sam@x.test", staff: true }`;

/** Whom the run signs in; the text of the tests is replaced by `SUITE`. */
const E2E = [ANN, SAM]
  .map((who, i) => `\n  test e2e "purge ${i}" against d { as ${who} expect(1).toBe(1) }`)
  .join("");

const SUITE = `
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { openTenantRows } from "../d/platform/purge.store";
import { systemScope } from "../d/platform/store";

// The database of the app, which it queries on the first request.
let client: any;
const { query } = PGlite.prototype as any;
(PGlite.prototype as any).query = function (...args: unknown[]) {
  client ??= this;
  return query.apply(this, args);
};

describe("ClosedOrg e2e", () => { it("purge 0 against d", async () => {
  await ensureBearer();
  const as = { ann: principalToken(${ANN}), sam: principalToken(${SAM}) };
  const send = async (who: "ann" | "sam", method: string, path: string, body?: unknown, headers = {}) => {
    const form = body instanceof FormData;
    const res = await fetch(ENDPOINTS.d + "/api" + path, {
      method,
      headers: { authorization: "Bearer " + as[who], ...(form || body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
    });
    const text = await res.text();
    if (res.status >= 300) throw new Error(method + " " + path + ": " + res.status + " " + text);
    return text ? JSON.parse(text) : null;
  };
  const upload = () => {
    const form = new FormData();
    form.append("file", new Blob(["scan"], { type: "text/plain" }), "scan.txt");
    return send("ann", "POST", "/files", form);
  };
  const folder = await send("ann", "POST", "/folders", { title: "F", parent: null });
  const page = await send("ann", "POST", "/pages", { folder: folder.id, tags: [{ name: "t" }] });
  await send("ann", "POST", "/pages/" + page.id + "/add_line", { text: "l" });
  await send("ann", "POST", "/shelves", { pinned: [page.id] });
  await send("ann", "POST", "/drafts", { body: "a document", scan: await upload() });
  const account = await send("ann", "POST", "/accounts", { label: "one", total: 0 });
  await send("ann", "POST", "/accounts/" + account.id + "/charge", { n: 5 });
  await send("sam", "GET", "/accounts", undefined, { "x-tenant-context": "${A1}", "x-access-reason": "ticket" });
  // Shared data a member of the tenant wrote.
  await send("ann", "POST", "/notices", { org: "shared", scan: await upload() });
  await send("ann", "POST", "/listings", { tenantId: "${A1}" });

  const rows = async (text: string, values: unknown[] = []) => (await client.query(text, values)).rows as any[];
  await send("ann", "POST", "/orgs/${A1}/close", {});
  for (let i = 0; i < 200 && (await rows("select 1 from d.__outbox where dispatched_at is null")).length > 0; i++)
    await new Promise((done) => setTimeout(done, 50));

  const naming = async () => {
    const tables = await rows("select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname in ('people', 'd') and tablename <> '__migrations'");
    const found: string[] = [];
    for (const { t } of tables)
      if ((await rows("select 1 from " + t + " as r where r::text ilike '%${A1}%' limit 1")).length > 0) found.push(t);
    return found.sort();
  };
  const before = await naming();
  const store = openTenantRows(drizzle(client) as never, systemScope("purge a closed tenant"), "d");
  await store.purge("${A1}", async () => {});
  expect(await naming()).toEqual(${JSON.stringify(LEFT_BY_PURGE)});
  // The tenant had rows of its own.
  expect(before).toEqual(expect.arrayContaining(["people.accounts", "people.drafts", "people.members", "people.pages", "people.shelves"]));
}); });
`;

it("a purge leaves no row that names the tenant but history, shared data and the registry's", async () => {
  const text = readFileSync(new URL("../behavioral/closed-org.ddd", import.meta.url), "utf8");
  const loaded = await loadMigratableSource(
    text.replace("\n}\n\nlanguage Domain {", `${E2E}\n}\n\nlanguage Domain {`),
  );
  if ("error" in loaded) throw new Error(JSON.stringify(loaded.error));
  const emission = await emissionFromLoom(loaded.loom, { wholeHelpers: true });
  const files = new Map(emission.files);
  const suite = [...files.keys()].find((f) => f.endsWith(".e2e.test.ts"))!;
  const emitted = files.get(suite)!;
  files.set(suite, emitted.slice(0, emitted.indexOf("\ndescribe(")) + SUITE);
  const uploads = mkdtempSync(join(tmpdir(), "purge-leftovers-"));
  const disk = "d/platform/resources/localDisk.ts";
  files.set(disk, files.get(disk)!.replace("process.env.UPLOADS_DIR", JSON.stringify(uploads)));
  // `ddd test` declines a model with a disk of its own; this run gives it one.
  const systems = loaded.loom.systems.map((sys) => ({
    ...sys,
    storages: sys.storages.map((s) => ({ ...s, type: "postgres" as const })),
  }));
  const host = createFastHost();
  try {
    const report = await host.run({
      ...loaded,
      loom: { ...loaded.loom, systems },
      emission: { ...emission, files },
    });
    expect(report.error).toBeUndefined();
    // The second test of the model only names who signs in.
    expect(report.results.map((r) => r.error ?? r.status).filter((r) => r !== "skip")).toEqual([
      "pass",
    ]);
  } finally {
    await host.close();
    rmSync(uploads, { recursive: true, force: true });
  }
}, 120_000);
