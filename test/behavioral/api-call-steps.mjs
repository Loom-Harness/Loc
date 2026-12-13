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
//   unkeyed      a request without the header runs every time        → the store guards keyed requests only
//   crash-once   a create that died between its call and its commit,
//                retried with its own key, calls again with the same
//                effect key: the callee replays and holds ONE order  → the effect key + the key store
//   effect-key   the key the callee stored is `<base>:<step>:<position>`
//                with the request's key as base                      → `effectKeyOf`
//   retry        a 503 and a 429 are tried again with the same key,
//                and the body completes with one order               → `remoteCallRetry` (row 787)
//   final-4xx    any other 4xx is tried once and fails the body,
//                naming the step and the status                      → `remoteCallRetry` + `apiStepFinalFailure` (788)
//
// The reactor `fulfil` keeps a run (`reactionRun`): segment 0 commits with
// the inbox claim, then each call is made and the segment after it commits
// with the run's record.
//
//   resume       a reactor that died after its first call's segment
//                committed is resumed by the sweep at position 1: the
//                first call is never sent again, the second is sent
//                with the key it carried before, and the run ends done
//                with one row of each, never turned backward           → recordSegment + the forward claim and sweep (rows 223, 665)
//   run-key      the calls are keyed `<run id>:<step>:<position>`      → `EFFECT_KEY_BASES` (run)
//   redelivered  the same event delivered again starts no second
//                run and makes no call                                 → the inbox claim in segment 0
//   run-failed   a call that fails for good ends the run failed,
//                naming the step                                       → `apiStepFinalFailure` (788)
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
import { fulfilOnShipmentRequested, startRunSweep } from ${J(join(shippingDir, "host/workflows.ts"))};
import { NoopDomainEventDispatcher } from ${J(join(shippingDir, "host/events.ts"))};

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
    // A handle whose first \`transaction()\` never returns: the process died
    // after the call answered, before the body's write committed.
    const dying = new Proxy(shippingHandle, {
      get(target, prop, receiver) {
        const member = Reflect.get(target, prop, receiver);
        if (prop !== "transaction") return member;
        return () => new Promise(() => {});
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
    const retried = await send(createShipping(shippingHandle), "POST", "/api/workflows/place_order", { code: "C1" }, place);
    const shipments = (await shippingDb.query("select status from shipping.shipments where order_code = 'C1'")).rows;
    check("crash-once: a create that died between its call and its commit, retried with its key, holds one order",
      beforeRetry === 1 && retried.status < 300 && (await ordersCoded("C1")) === 1 && shipments.length === 1,
      { beforeRetry, status: retried.status, body: await retried.text(), orders: await ordersCoded("C1"), shipments });

    // effect-key
    const stored = (await keysOf()).map((r) => r.key);
    check("effect-key: the callee stored <base>:<step>:<position> with the request's key as base",
      stored.includes("place-1:orders.createOrder:0"),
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

    // The reactor.  A handle whose \`transaction()\` call numbered \`dieAt\`
    // never returns: the process died there.
    process.env.WORKFLOW_RUN_LEASE_MS = "200";
    const dyingAt = (dieAt) => {
      let n = 0;
      return new Proxy(shippingHandle, {
        get(target, prop, receiver) {
          const member = Reflect.get(target, prop, receiver);
          if (prop !== "transaction") return member;
          return async (...args) => {
            n += 1;
            if (n === dieAt) return new Promise(() => {});
            return member.apply(target, args);
          };
        },
      });
    };
    const runs = async () =>
      (await shippingDb.query("select id, status, direction, seq, steps, failure from shipping_svc.__workflow_run where workflow = 'fulfil' order by started_at")).rows;
    const until = async (pred, ms = 10000) => {
      const end = Date.now() + ms;
      while (!(await pred())) {
        if (Date.now() > end) return false;
        await sleep(20);
      }
      return true;
    };
    const fulfilled = async (code) =>
      (await shippingDb.query("select 1 from shipping.shipments where order_code = $1 and status like 'Fulfilled %'", [code])).rows.length;
    const requested = (code, id) => ({ type: "ShipmentRequested", code, __eventId: id });

    // resume: transactions 1 (segment 0) and 2 (segment 1) commit; the third
    // (segment 2, after the second call answered) never returns.
    void fulfilOnShipmentRequested(dyingAt(3), NoopDomainEventDispatcher, requested("Z1", "00000000-0000-4000-8000-0000000000a1"));
    await until(async () => (seen["Z1-B"]?.length ?? 0) >= 1);
    const stopSweep = startRunSweep(shippingHandle, NoopDomainEventDispatcher, { intervalMs: 20, owner: "sweeper" });
    const resumed = await until(async () => (await runs())[0]?.status === "done");
    stopSweep();
    const [run1] = await runs();
    check("resume: the sweep resumes a crashed reactor at its recorded position; the first call is not sent again",
      resumed && run1?.direction === "forward" && seen.Z1?.length === 1 && seen["Z1-B"]?.length === 2 && new Set(seen["Z1-B"]).size === 1 &&
        (await ordersCoded("Z1")) === 1 && (await ordersCoded("Z1-B")) === 1 && (await fulfilled("Z1-B")) === 1,
      { run: run1, calls: { first: seen.Z1, second: seen["Z1-B"] }, orders: [await ordersCoded("Z1"), await ordersCoded("Z1-B")], shipped: await fulfilled("Z1-B") });

    // run-key
    check("run-key: the reactor's calls are keyed <run id>:<step>:<position>",
      run1 !== undefined && seen.Z1?.[0] === run1.id + ":orders.createOrder:0" && seen["Z1-B"]?.[0] === run1.id + ":orders.createOrder:1",
      { run: run1?.id, keys: [seen.Z1, seen["Z1-B"]] });

    // redelivered
    await fulfilOnShipmentRequested(shippingHandle, NoopDomainEventDispatcher, requested("Z1", "00000000-0000-4000-8000-0000000000a1"));
    check("redelivered: the same event again starts no second run and makes no call",
      (await runs()).length === 1 && seen.Z1?.length === 1 && seen["Z1-B"]?.length === 2,
      { runs: (await runs()).length, calls: [seen.Z1?.length, seen["Z1-B"]?.length] });

    // run-failed
    faults["Y1-B"] = [409];
    const failedReaction = await fulfilOnShipmentRequested(shippingHandle, NoopDomainEventDispatcher, requested("Y1", "00000000-0000-4000-8000-0000000000b1")).then(() => "ok", (e) => String(e));
    const failedRun = (await runs()).at(-1);
    check("run-failed: a call that fails for good ends the run failed, naming the step",
      failedReaction !== "ok" && failedRun?.status === "failed" && failedRun.failure?.step === "orders.createOrder" &&
        seen["Y1-B"]?.length === 1 && (await fulfilled("Y1-B")) === 0,
      { error: failedReaction, run: failedRun, calls: seen["Y1-B"] });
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
