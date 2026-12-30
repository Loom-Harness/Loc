// A reaction continues the workflow instance the database holds, on node with
// `persistence: mikroorm`.  One EntityManager serves the whole process and
// answers a read by primary key from the rows it has already seen, so a body that
// loaded through it would continue its own last copy and overwrite what another
// replica stored since.  An UPDATE beside the server stands in for that replica.
//
//   node instance-freshness-mikroorm.mjs      (from test/behavioral, DATABASE_URL set)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { startMockIssuer } from "./oidc-mock.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bearer } from "../support/bearer.mjs";
import { reportChecks, runOnMikroApp } from "./mikro-app.mjs";

const MODEL = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "corpus", "workflow-instance-tenancy.ddd");

export const runMikroInstanceFreshnessChecks = (databaseUrl, port) =>
  runOnMikroApp({ model: MODEL, databaseUrl, port }, async ({ check, q, ok }) => {
    const alice = bearer({ id: "alice", tenantId: "00000000-0000-4000-8000-0000000000a1", role: "clerk", permissions: [] });
    const quote = (await ok(alice, "POST", "/api/quotes", { code: "a-1" })).id;
    const plan = (await ok(alice, "POST", "/api/plans", { code: "basic" })).id;
    const seats = async () => (await q("select seats from sales.reservations where plan_id = $1", [plan])).map((r) => r.seats);
    const stores = async (want) => {
      const end = Date.now() + 10_000;
      while ((await seats())[0] !== want && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
      return seats();
    };
    await ok(alice, "POST", `/api/quotes/${quote}/reserve`, { plan, seats: 51 });
    await stores(51);
    await ok(alice, "POST", `/api/quotes/${quote}/extend`, { plan, seats: 1 });
    const own = await stores(52);
    check("a reaction continues the instance", own.length === 1 && own[0] === 52, own);
    await q("update sales.reservations set seats = 200 where plan_id = $1", [plan]);
    await ok(alice, "POST", `/api/quotes/${quote}/extend`, { plan, seats: 1 });
    const after = await stores(201);
    check("a reaction continues what another replica stored since", after.length === 1 && after[0] === 201, after);
  });

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit(reportChecks(await runMikroInstanceFreshnessChecks(url, 8125)) ? 0 : 1);
}
