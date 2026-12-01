// Auto-generated.  Do not edit by hand.
import { describe, it, expect } from "vitest";

// Override per environment; defaults match the docker-compose ports.
const ENDPOINTS: Record<string, string> = {
  d: process.env.E2E_D_BASE ?? "http://localhost:4000",
};

// Canonical destroy — `DELETE /api/<aggs>/{id}`.
//
// Unlike `__post` / `__get` this asserts the SUCCESS status, not just `r.ok`.
// The derivation declares destroy with NO response type, and
// `test/ir/api-surface-parity.test.ts` reads shape "none" (204, empty body) off
// all five backends' own routers — Hono's `204: { description: "No Content" }`,
// FastAPI's `status_code=204` with no `response_model`, Spring's `void`,
// ASP.NET's bare `[ProducesResponseType(204)]`, Phoenix's
// `send_resp(conn, 204, "")`.  A backend that answers 200-with-a-body still
// satisfies `r.ok`, which is exactly how the canonical `update` route shipped a
// 200 against a declared 204 (#2342) with every spec-vs-spec gate green.  So the
// declared contract is checked here, where a real request can see it.
async function __delete(url: string): Promise<__WireBody> {
  const r = await fetch(url, { method: "DELETE", headers: __authHeaders() });
  const text = await r.text();
  if (!r.ok) throw new Error(`DELETE ${url} → ${r.status} ${r.statusText}${text ? ": " + text : ""}`);
  if (r.status !== 204 || text !== "") {
    throw new Error(`DELETE ${url} → ${r.status}: expected 204 No Content with an empty body, got ${r.status} ${JSON.stringify(text.slice(0, 200))}`);
  }
  // 204 carries no body; there is nothing to bind.
  return null;
}

// One routed-handler call.  `body` is omitted for a bodyless method (GET /
// DELETE), whose params are all path- or query-bound — `fetch` refuses a body
// there, and the e2e renderer refuses the call rather than dropping an
// argument silently.  The thrown message carries `→ <status>`, the shape
// `expect(...).toThrow(N)` matches on.
async function __route(method: string, url: string, body?: unknown): Promise<__WireBody> {
  const headers: Record<string, string> = { ...__authHeaders() };
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const r = await fetch(url, init);
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${r.statusText}${text ? ": " + text : ""}`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${method} ${url} → ${r.status}: expected JSON, got ${JSON.stringify(text.slice(0, 200))}`);
  }
}

// The parsed JSON body of one generated call.  A generated assertion reads
// DECLARED wire fields straight off it (`read.code`, `page.items[0].total`),
// and this project has no DTO types to import — the wire schemas live inside
// the backend project, which the suite deliberately does not depend on (it
// talks HTTP to a RUNNING service, possibly a different backend than the one
// the types would come from).  So the JSON boundary is typed once, here, with
// a name that says what it is.  Typing it `unknown` instead made EVERY emitted
// assertion a `TS18046: 'x' is of type 'unknown'` error — the emitted `e2e/`
// project did not type-check for any system, which nothing noticed because
// nothing compiled it.
// biome-ignore lint/suspicious/noExplicitAny: the boundary of an untyped JSON wire; narrowing it would require importing the backend's DTOs, which is exactly the coupling this suite avoids.
type __WireBody = any;

// When the target system requires auth, every request must carry a principal
// or the backend rejects it 401 before the assertion's real path
// (create/validation/not-found) is ever reached.  The harness stays
// provider-agnostic and supports both auth modes:
//   • OIDC systems — forward a JWT from `E2E_BEARER_TOKEN` (the runner mints it).
//   • dev-stub systems (no `auth {}` block) — inject `x-dev-claims`, a
//     base64-encoded JSON of principal claims (keyed by declared `user` field,
//     e.g. `{"tenantId":"acme","role":"agent"}`), which every backend's dev-stub
//     verifier merges over its built-in identity.  This is the exact mechanism
//     the tenancy-e2e isolation harness uses.  `E2E_DEV_CLAIMS` is the raw JSON;
//     an unset/empty value sends no header (auth-less systems ignore it anyway).
function __authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = process.env.E2E_BEARER_TOKEN;
  if (token) headers.authorization = `Bearer ${token}`;
  const claims = process.env.E2E_DEV_CLAIMS;
  if (claims) headers["x-dev-claims"] = Buffer.from(claims).toString("base64");
  return headers;
}

// ── Test isolation ─────────────────────────────────────────────────────────
// This suite drives a REAL database through a RUNNING backend, so without a
// reset between blocks it is not idempotent: an exact count assertion is
// green on a fresh database and red on the second run of the same one, and
// every `it()` is coupled to the blocks that ran before it.  A per-test
// TRANSACTION cannot close that — the suite talks HTTP to a separate process,
// so it has no transaction to share — so each block instead asks the backend
// to put its own state back.
//
// SAFETY.  The reset truncates every table, so it never fires unless BOTH
// ends opted in on purpose.  Three gates:
//
//   • here — the request is only SENT when this suite was handed the reset
//     token (`TEST_RESET_TOKEN`) AND the target is a loopback address.
//     Without the token the suite warns once and runs against SHARED state;
//     pointing it at a deployed environment
//     (`E2E_<DEPLOYABLE>_BASE=https://staging.example.com`) disables it by
//     construction, with deliberately NO remote override.
//
//   • on the backend — the route is served only with an explicit
//     `TEST_RESET=1` AND the same `TEST_RESET_TOKEN`, and refuses
//     (403) a request whose `x-test-reset-token` header does not carry it.
//     Neither the generated docker-compose.yml nor any dev profile turns it on.
//
// `E2E_RESET=off` turns it off entirely, for a suite whose blocks are written
// to accumulate on purpose.
const __RESET_PATH = "/__test/reset";
const __RESET_HEADER = "x-test-reset-token";

function __isLoopbackBase(base: string): boolean {
  let host: string;
  try {
    host = new URL(base).hostname.toLowerCase();
  } catch {
    // Not a URL this can reason about — treat as remote and reset nothing.
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  // `URL.hostname` KEEPS the brackets on an IPv6 literal (and normalizes the
  // long form, so `[0:0:0:0:0:0:0:1]` already arrives as `[::1]`); strip them
  // anyway so this does not rest on that normalization.
  if (host.replace(/^\[|\]$/g, "") === "::1") return true;
  // The whole 127.0.0.0/8 block, not just 127.0.0.1.
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

// Bases already reset in this process, for the default per-file mode.
const __resetOnce = new Set<string>();
// Bases that answered 404 — warned about once, then left alone.
const __resetUnavailable = new Set<string>();
// Whether the "no reset token, shared state" warning has printed.
let __resetTokenWarned = false;

/** Print a warning without ever being the reason a suite fails.
 *
 *  Two hosts, two different gaps, both measured:
 *
 *    • under vitest, `console` output from a PASSING test is swallowed by the
 *      default reporter — and this warning prints exactly when the suite goes
 *      on to pass — so `process.stderr` is tried first;
 *    • under a harness that evaluates this file with a partial `process` shim,
 *      `process.stderr` is UNDEFINED, and reaching for `.write` on it threw
 *      "Cannot read properties of undefined" out of the reset and took 59 cases
 *      down with it.
 *
 *  So: try stderr, fall back to console, and swallow anything either throws.
 *  A diagnostic must never become the fault it was describing. */
function __warnOnce(message: string): void {
  try {
    const err = typeof process !== "undefined" ? process.stderr : undefined;
    if (err && typeof err.write === "function") {
      err.write(message);
      return;
    }
  } catch {
    // fall through to console
  }
  try {
    console.warn(message);
  } catch {
    // nowhere left to print — still not a reason to fail the suite
  }
}

/** Put the target back to its just-migrated-and-seeded state.
 *
 *  Only when this suite holds `TEST_RESET_TOKEN` (and the target is
 *  loopback); otherwise it warns once and resets nothing.
 *
 *  `E2E_RESET` picks WHEN:
 *
 *    per-file  (default)  once per target, before the first test that uses it
 *    per-test             before every test
 *    off                  never
 *
 *  The default is per-FILE because per-test changes what a `test e2e` block
 *  MEANS.  A block is free to build on rows an earlier block created — several
 *  do on purpose, one of them named "the second … beside the first" — and
 *  resetting between them turns those into failures.  Per-file is what the
 *  finding actually asks for: the suite starts from the same state every run,
 *  so a second `npm test` against the same stack behaves exactly like the
 *  first, and nothing that passed before stops passing.
 *
 *  `per-test` is the stronger contract — each block sees only the rows it
 *  creates, so a count assertion no longer depends on block ORDER — and is
 *  worth opting into for a suite written that way.  It costs one extra round
 *  trip per block (measured: median 6.0 ms against a local Postgres). */
async function __resetState(base: string): Promise<void> {
  const mode = process.env.E2E_RESET ?? "per-file";
  if (mode === "off") return;
  if (mode !== "per-test" && __resetOnce.has(base)) return;
  if (!__isLoopbackBase(base)) return;
  // Opt-in: no token, no reset — never truncate a stack nobody pointed this
  // suite at on purpose (finding H-30 erased a dev database exactly so).
  const token = process.env.TEST_RESET_TOKEN ?? "";
  if (token === "") {
    if (!__resetTokenWarned) {
      __resetTokenWarned = true;
      __warnOnce(
        [
          "",
          "[e2e] No state reset: TEST_RESET_TOKEN is not set — these tests SHARE a database.",
          "      They are green on a fresh one and can fail on a re-run.",
          "      The reset TRUNCATES EVERY TABLE of the target, so it is opt-in. To use it",
          "      against a THROWAWAY stack, start each backend with",
          "        TEST_RESET=1 TEST_RESET_TOKEN=<secret>",
          "      and run this suite with TEST_RESET_TOKEN=<secret>. Otherwise use a",
          "      fresh database per run:",
          "        docker compose down -v && docker compose up --build -d",
          "",
        ].join("\n"),
      );
    }
    return;
  }
  __resetOnce.add(base);
  const url = `${base}${__RESET_PATH}`;
  let r: Response;
  try {
    r = await fetch(url, {
      method: "POST",
      headers: { ...__authHeaders(), [__RESET_HEADER]: token },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`E2E state reset could not reach ${url}: ${message}`);
  }
  if (r.ok) return;
  const detail = await r.text().catch(() => "");
  if (r.status === 404) {
    // NOT fatal: the suite holds a token but this backend was not started with
    // the reset switched on (it answers 404 having touched nothing).  Degrade
    // to shared state and SAY SO once, rather than surfacing it later as a
    // bare `expected 6 to be 2` in whichever block happened to count rows.
    if (!__resetUnavailable.has(base)) {
      __resetUnavailable.add(base);
      __warnOnce(
        [
          "",
          `[e2e] No state reset at ${base} (404) — these tests SHARE a database.`,
          "      They are green on a fresh one and can fail on a re-run.",
          "      Enable it by starting the backend with TEST_RESET=1 and the same",
          "      TEST_RESET_TOKEN. Otherwise use a fresh database per run:",
          "        docker compose down -v && docker compose up --build -d",
          "",
        ].join("\n"),
      );
    }
    return;
  }
  // Anything else IS a fault the author has to see — a 500 from the truncate,
  // a proxy in the way — and silently carrying on would hide it.
  throw new Error(
    [
      `E2E state reset failed: POST ${url} → ${r.status}${detail ? ": " + detail.slice(0, 200) : ""}`,
      "",
      r.status === 403
        ? "The backend refused the token: TEST_RESET_TOKEN here must equal the one the backend was started with."
        : "",
      "Without it this suite is NOT idempotent — it passes on a fresh database",
      "and fails on the second run of the same one, because every test shares",
      "state with the tests before it.",
      "",
      "Otherwise: run against a FRESH database each time (docker compose down -v),",
      "or set E2E_RESET=off to accept shared state and write assertions that",
      "tolerate it.",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

async function __post(url: string, body: unknown): Promise<__WireBody> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...__authHeaders() },
    body: JSON.stringify(body ?? {}),
  });
  const text = await r.text();
  // Check the status BEFORE parsing: a 404 (or any error) often carries a
  // non-JSON body (e.g. Hono's "404 Not Found"), and parsing it first would
  // mask the real status behind an opaque "JSON Parse error".
  if (!r.ok) throw new Error(`POST ${url} → ${r.status} ${r.statusText}${text ? ": " + text : ""}`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`POST ${url} → ${r.status}: expected JSON, got ${JSON.stringify(text.slice(0, 200))}`);
  }
}

async function __get(url: string): Promise<__WireBody> {
  const r = await fetch(url, { headers: __authHeaders() });
  const text = await r.text();
  if (!r.ok) throw new Error(`GET ${url} → ${r.status} ${r.statusText}${text ? ": " + text : ""}`);
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`GET ${url} → ${r.status}: expected JSON, got ${JSON.stringify(text.slice(0, 200))}`);
  }
}

async function __getQuery(url: string, params: Record<string, unknown>): Promise<__WireBody> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v != null) qs.set(k, String(v));
  }
  const full = qs.toString().length > 0 ? `${url}?${qs}` : url;
  return __get(full);
}

describe("TenantGated e2e", () => {
  it("tenantOwned stamps the principal's tenant so same-tenant reads round-trip against d", async () => {
    const base = ENDPOINTS.d;
    await __resetState(base);
    const inv = await __post(`${base}/api/invoices`, ({ number: "INV-1", amountDue: 100 }));
    const mine = await __route("GET", `${base}/api/invoices/by_number/${encodeURIComponent(String("INV-1"))}`);
    expect(mine.length).toBe(1);
    const p = await __post(`${base}/api/plans`, ({ code: "PRO", monthlyPrice: 50 }));
    const readPlan = await __get(`${base}/api/plans/${p.id}`);
    expect(readPlan.code).toBe("PRO");
    await __post(`${base}/api/invoices/${inv.id}/update`, ({ number: "INV-1B", amountDue: 250 }));
    const updatedInv = await __get(`${base}/api/invoices/${inv.id}`);
    expect(updatedInv.number).toBe("INV-1B");
    expect(updatedInv.amountDue).toBe(250);
    await __post(`${base}/api/plans/${p.id}/update`, ({ code: "PRO-PLUS", monthlyPrice: 60 }));
    const updatedPlan = await __get(`${base}/api/plans/${p.id}`);
    expect(updatedPlan.code).toBe("PRO-PLUS");
    expect(updatedPlan.monthlyPrice).toBe(60);
    const invoices = await __getQuery(`${base}/api/invoices`, {});
    expect(invoices.items.length).toBe(1);
    expect(invoices.total).toBe(1);
    const plans = await __getQuery(`${base}/api/plans`, {});
    expect(plans.items.length).toBe(1);
    expect(plans.total).toBe(1);
    const deferred = await __post(`${base}/api/invoices/${inv.id}/defer`, ({ reason: "parts" }));
    expect(deferred.type).toBe("Deferred");
    expect(deferred.reason).toBe("parts");
    expect(await __post(`${base}/api/invoices/${inv.id}/owed`, {})).toBe(250);
    await expect(async () => { await __post(`${base}/api/invoices`, ({ number: "NEG", amountDue: -1 })); }).rejects.toThrow(/→ 422\b/);
    await expect(async () => { await __post(`${base}/api/invoices/${inv.id}/update`, ({ number: "INV-1B", amountDue: -5 })); }).rejects.toThrow(/→ 422\b/);
    const wo = await __post(`${base}/api/invoices`, ({ number: "WO-1", amountDue: 40 }));
    await __post(`${base}/api/invoices/${wo.id}/write_off`, {});
    expect((await __get(`${base}/api/invoices/${wo.id}`)).amountDue).toBe(0);
    await __delete(`${base}/api/invoices/${wo.id}`);
    const pay = await __post(`${base}/api/payments`, ({ invoice: inv.id, plan: p.id, amount: 3 }));
    const readPay = await __get(`${base}/api/payments/${pay.id}`);
    expect(readPay.invoice).toBe(inv.id);
    expect(readPay.plan).toBe(p.id);
    await __post(`${base}/api/payments/${pay.id}/update`, ({ invoice: inv.id, amount: 4 }));
    await __post(`${base}/api/payments/${pay.id}/relink`, ({ to: inv.id }));
    expect((await __get(`${base}/api/payments/${pay.id}`)).amount).toBe(4);
    expect((await __getQuery(`${base}/api/payments`, {})).total).toBe(1);
    await expect(async () => { await __post(`${base}/api/payments`, ({ invoice: "00000000-0000-4000-8000-000000000001", amount: 1 })); }).rejects.toThrow(/→ 422\b/);
    await expect(async () => { await __post(`${base}/api/payments/${pay.id}/relink`, ({ to: "00000000-0000-4000-8000-000000000001" })); }).rejects.toThrow(/→ 422\b/);
    await __delete(`${base}/api/payments/${pay.id}`);
    await __delete(`${base}/api/invoices/${inv.id}`);
    await expect(async () => { await __get(`${base}/api/invoices/${inv.id}`); }).rejects.toThrow(/→ 404\b/);
    const noInvoices = await __getQuery(`${base}/api/invoices`, {});
    expect(noInvoices.items.length).toBe(0);
    expect(noInvoices.total).toBe(0);
    const goneFromFind = await __route("GET", `${base}/api/invoices/by_number/${encodeURIComponent(String("INV-1B"))}`);
    expect(goneFromFind.length).toBe(0);
    await __delete(`${base}/api/plans/${p.id}`);
    await expect(async () => { await __get(`${base}/api/plans/${p.id}`); }).rejects.toThrow(/→ 404\b/);
    const noPlans = await __getQuery(`${base}/api/plans`, {});
    expect(noPlans.items.length).toBe(0);
    expect(noPlans.total).toBe(0);
    const org = await __post(`${base}/api/organizations`, ({ name: "Acme" }));
    await expect(async () => { await __get(`${base}/api/organizations/${org.id}`); }).rejects.toThrow(/→ 404\b/);
    const orgs = await __getQuery(`${base}/api/organizations`, {});
    expect(orgs.items.length).toBe(0);
    expect(orgs.total).toBe(0);
  });

});
