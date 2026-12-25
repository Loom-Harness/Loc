// Calls to another deployable on node (ruling 783), checked on the generated
// code of `api-call-steps.ddd` against two PGlite databases, one per
// deployable.  The caller's fetch to `orders` is handed to the callee's app in
// the same process.  A crash is a request that never returns: the caller's
// database handle stops answering at its first `transaction()` call — after
// the call to `orders` answered, before the body's own write commits.  Each
// check names the mechanism it rests on; breaking that mechanism makes it fail:
//
//   replay       a repeated key with the same request answers the first
//                answer and creates one row                          → the callee's key store
//   mismatch     the same key with a different request answers 422   → the stored request hash
//   atomic       the answer and the effect commit together: when the
//                answer cannot be stored, the effect is not there      → the request's transaction
//   unkeyed      a request without the header runs every time        → the store guards keyed requests only
//   crash-once   a create that died between its call and its commit,
//                retried with its own key, calls again with the same
//                effect key: the callee replays and holds ONE order  → the effect key + the key store
//   effect-key   the key the callee stored is `<base>:<step>:<position>`
//                with the request's base                           → `effectKeyOf`
//   retry        a 503 and a 429 are tried again with the same key,
//                and the body completes with one order               → `remoteCallRetry` (row 787)
//   final-4xx    any other 4xx is tried once and fails the body      → `remoteCallRetry`
//   refused      a commit the callee's database refuses is such a 4xx: one call, no
//                order, and the caller's body fails                  → `refused-commit.ts`
//
//   node api-call-steps.mjs        (from test/behavioral, after `npm ci`)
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
const ORDERS_URL = "http://orders.test";

function entrySource(ordersDir, shippingDir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as ordersSchema from ${J(join(ordersDir, "host/schema.ts"))};
import * as shippingSchema from ${J(join(shippingDir, "host/schema.ts"))};
import { createApp as createOrders } from ${J(join(ordersDir, "host/app.ts"))};
import { createApp as createShipping } from ${J(join(shippingDir, "host/app.ts"))};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function run() {
  const ordersDb = new PGlite();
  const shippingDb = new PGlite();
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const realFetch = globalThis.fetch;
  try {
    ${applyMigrationsStmt(ordersDir, "ordersDb")}
    ${applyMigrationsStmt(shippingDir, "shippingDb")}
    const orders = createOrders(drizzle(ordersDb, { schema: ordersSchema }));
    const shippingHandle = drizzle(shippingDb, { schema: shippingSchema });
    // The caller's calls to \`orders\` reach the callee app.
    // \`faults[code]\` lists the statuses \`orders\` answers, one per attempt,
    // before the call for that order code reaches it; \`seen[code]\` records
    // each attempt's key.
    const faults = {};
    const seen = {};
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== ${J(ORDERS_URL)}) return realFetch(input, init);
      const code = typeof init?.body === "string" ? JSON.parse(init.body).code : undefined;
      if (code !== undefined) (seen[code] ??= []).push(new Headers(init.headers).get("idempotency-key"));
      const fault = code === undefined ? undefined : faults[code]?.shift();
      if (fault !== undefined) return new Response("{}", { status: fault, headers: { "content-type": "application/json" } });
      return orders.fetch(new Request(url, init));
    };
    // A handle whose first \`transaction()\` runs its body, rolls back and never
    // returns: the process died after the call answered, before the commit.
    let died = false;
    const dying = new Proxy(shippingHandle, {
      get(target, prop) {
        if (prop === "transaction" && !died) {
          died = true;
          return (body) => {
            target.transaction(async (tx) => {
              await body(tx);
              throw new Error("died");
            }).catch(() => undefined);
            return new Promise(() => undefined);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const send = (app, method, path, body, headers = {}) =>
      app.fetch(new Request("http://x" + path, {
        method,
        headers: { "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
    const ordersCoded = async (code) =>
      (await ordersDb.query("select id from orders.orders where code = $1", [code])).rows.length;
    const keysOf = async () => (await ordersDb.query("select key, status from orders_svc.__idempotency_key order by created_at")).rows;

    // replay
    const k = { "idempotency-key": "replay-1" };
    const first = await send(orders, "POST", "/api/orders", { code: "R1", status: "Draft" }, k);
    const firstBody = await first.text();
    const again = await send(orders, "POST", "/api/orders", { code: "R1", status: "Draft" }, k);
    const againBody = await again.text();
    check("replay: a repeated key with the same request answers the first answer and creates one row",
      first.status === 201 && again.status === 201 && firstBody === againBody && (await ordersCoded("R1")) === 1,
      { first: [first.status, firstBody], again: [again.status, againBody], rows: await ordersCoded("R1") });

    // mismatch
    const other = await send(orders, "POST", "/api/orders", { code: "R2", status: "Draft" }, k);
    check("mismatch: the same key with a different request answers 422",
      other.status === 422 && (await ordersCoded("R2")) === 0,
      { status: other.status, body: await other.text() });

    // atomic: the answer cannot be stored, so the effect must not stay.
    await ordersDb.exec(
      "create function orders_svc.no_answer() returns trigger language plpgsql as $f$ begin raise exception 'no answer'; end $f$;" +
      "create trigger no_answer before update on orders_svc.__idempotency_key for each row when (new.status is not null) execute function orders_svc.no_answer();",
    );
    const a1 = { "idempotency-key": "atomic-1" };
    const lost = await send(orders, "POST", "/api/orders", { code: "A1", status: "Draft" }, a1);
    const afterLost = await ordersCoded("A1");
    await ordersDb.exec("drop trigger no_answer on orders_svc.__idempotency_key");
    const redo = await send(orders, "POST", "/api/orders", { code: "A1", status: "Draft" }, a1);
    check("atomic: an answer that cannot be stored leaves no effect, and the retry applies it once",
      lost.status === 500 && afterLost === 0 && redo.status === 201 && (await ordersCoded("A1")) === 1,
      { lost: lost.status, afterLost, redo: redo.status, rows: await ordersCoded("A1") });

    // unkeyed
    await send(orders, "POST", "/api/orders", { code: "U1", status: "Draft" });
    await send(orders, "POST", "/api/orders", { code: "U1", status: "Draft" });
    check("unkeyed: a request without the header runs every time", (await ordersCoded("U1")) === 2,
      { rows: await ordersCoded("U1") });

    // crash-once
    const place = { "idempotency-key": "place-1" };
    void send(createShipping(dying), "POST", "/api/workflows/place_order", { code: "C1" }, place);
    for (let i = 0; i < 200 && (await ordersCoded("C1")) === 0; i += 1) await sleep(10);
    const beforeRetry = await ordersCoded("C1");
    // The dead process still holds the caller's own key; its claim lapses
    // (\`IDEMPOTENCY_CLAIM_MS\`), which this expires without waiting it out.
    await shippingDb.query("update shipping_svc.__idempotency_key set locked_until = now() - interval '1 second' where status is null");
    const retried = await send(createShipping(shippingHandle), "POST", "/api/workflows/place_order", { code: "C1" }, place);
    const shipments = (await shippingDb.query("select status from shipping.shipments where order_code = 'C1'")).rows;
    check("crash-once: a create that died between its call and its commit, retried with its key, holds one order",
      beforeRetry === 1 && retried.status < 300 && (await ordersCoded("C1")) === 1 && shipments.length === 1,
      { beforeRetry, status: retried.status, body: await retried.text(), orders: await ordersCoded("C1"), shipments });

    // effect-key
    const stored = (await keysOf()).map((r) => r.key);
    check("effect-key: the callee stored <base>:<step>:<position> with the request's base",
      stored.some((k) => /^request-key:[0-9a-f]{64}:orders\\.createOrder:0$/.test(k)),
      { stored });
    // retry
    faults.T1 = [503, 429];
    const kept = await send(createShipping(shippingHandle), "POST", "/api/workflows/place_order", { code: "T1" }, { "idempotency-key": "retry-1" });
    check("retry: a 503 and a 429 are tried again with the same key; the body completes with one order",
      kept.status < 300 && seen.T1?.length === 3 && new Set(seen.T1).size === 1 && (await ordersCoded("T1")) === 1,
      { status: kept.status, attempts: seen.T1, orders: await ordersCoded("T1") });

    // final-4xx
    faults.F1 = [409, 409];
    const refused = await send(createShipping(shippingHandle), "POST", "/api/workflows/place_order", { code: "F1" });
    const refusedBody = await refused.text();
    const shipped = (await shippingDb.query("select 1 from shipping.shipments where order_code = 'F1'")).rows.length;
    check("final-4xx: any other 4xx is tried once and fails the body",
      refused.status >= 400 && seen.F1?.length === 1 && shipped === 0 && (await ordersCoded("F1")) === 0,
      { status: refused.status, body: refusedBody, attempts: seen.F1, shipped });

    // refused: the callee's database refuses the commit as it does a serialization failure.
    await ordersDb.exec(
      "create function orders_svc.refuse() returns trigger language plpgsql as $f$ begin raise exception 'refused' using errcode = '40001'; end $f$;" +
      "create constraint trigger refuse after insert on orders.orders deferrable initially deferred for each row when (new.code = 'S1') execute function orders_svc.refuse();",
    );
    const direct = await send(orders, "POST", "/api/orders", { code: "S1", status: "Draft" });
    const directBody = await direct.json();
    const lostOut = await send(createShipping(shippingHandle), "POST", "/api/workflows/place_order", { code: "S1" });
    const placedAnyway = (await shippingDb.query("select 1 from shipping.shipments where order_code = 'S1'")).rows.length;
    check("refused: a commit the callee's database refuses is called once and fails the body",
      direct.status === 409 && directBody.code === "problem.concurrent-write" &&
        lostOut.status >= 400 && seen.S1?.length === 1 && placedAnyway === 0 && (await ordersCoded("S1")) === 0,
      { direct: [direct.status, directBody], status: lostOut.status, body: await lostOut.text(), attempts: seen.S1, placedAnyway });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  } finally {
    globalThis.fetch = realFetch;
    await ordersDb.close().catch(() => undefined);
    await shippingDb.close().catch(() => undefined);
  }
  return checks;
}
`;
}

/** Generate the model, bundle the entry, run the checks; returns the checks. */
export async function runApiCallStepChecks() {
  const genDir = mkdtempSync(join(tmpdir(), "loom-api-steps-"));
  const workDir = join(HERE, ".work", "api-call-steps");
  mkdirSync(workDir, { recursive: true });
  try {
    const src = join(HERE, "api-call-steps.ddd");
    execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    process.env.ORDERS_URL = ORDERS_URL;
    writeFileSync(entry, entrySource(join(genDir, "orders_svc"), join(genDir, "shipping_svc")));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const { run } = await import(pathToFileURL(bundle).href);
    return await run();
  } finally {
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await runApiCallStepChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} api-call-step checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
