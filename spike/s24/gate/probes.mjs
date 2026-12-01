#!/usr/bin/env node
// S24 spike: tenant / authorization / rule probes for spike/s24/model.ddd,
// HAND-DERIVED from the `entrySurface` plan fact (spike/s24/entry-surface.json).
// Every probe names the model rule it judges, so a failure points at the
// construct, not only at the request.
//
//   BASE=http://localhost:4100 RESET_TOKEN=s24tok node spike/s24/gate/probes.mjs [--json out.json]
//
// Harness assumptions (the harness contract, see README): POST /__test/reset
// with x-test-reset-token; principals forged through x-dev-claims (base64 JSON).
const BASE = process.env.BASE ?? "http://localhost:4100";
const TOKEN = process.env.RESET_TOKEN ?? "";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const P = {
  A: { id: "11111111-1111-4111-8111-111111111111", tenantId: "acme", role: "agent" },
  A_VISITOR: { id: "22222222-2222-4222-8222-222222222222", tenantId: "acme", role: "visitor" },
  B: { id: "33333333-3333-4333-8333-333333333333", tenantId: "globex", role: "agent" },
  NULL_TENANT: { id: "44444444-4444-4444-8444-444444444444", tenantId: null, role: "agent" },
};
const ABSENT = "00000000-0000-4000-8000-00000000abcd";

async function call(who, method, path, body, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (who === "MALFORMED") headers["x-dev-claims"] = "%%%not-base64-json";
  else if (who) headers["x-dev-claims"] = b64(P[who]);
  const init = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const r = await fetch(BASE + path, init);
  const text = await r.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: r.status, json, text, ctype: r.headers.get("content-type") ?? "" };
}

const results = [];
function rec(rule, probe, ok, detail) {
  results.push({ rule, probe, ok, detail: ok ? "" : detail });
}
async function expectStatus(rule, probe, p, want) {
  const r = await p;
  const ok = Array.isArray(want) ? want.includes(r.status) : r.status === want;
  rec(rule, probe, ok, `expected ${want}, got ${r.status} ${r.text.slice(0, 160)}`);
  return r;
}

async function reset() {
  const r = await fetch(`${BASE}/__test/reset`, { method: "POST", headers: { "x-test-reset-token": TOKEN } });
  if (!r.ok) throw new Error(`reset failed: ${r.status} ${await r.text()}`);
}

async function seedA() {
  const inv = await call("A", "POST", "/api/invoices", { number: "A-INV", amountDue: 100 });
  const plan = await call("A", "POST", "/api/plans", { code: "A-PLAN", monthlyPrice: 10 });
  const pay = await call("A", "POST", "/api/payments", { invoice: inv.json?.id, plan: plan.json?.id, amount: 5 });
  if (inv.status !== 201 || plan.status !== 201 || pay.status !== 201)
    throw new Error(`seed failed: ${inv.status}/${plan.status}/${pay.status} ${inv.text} ${pay.text}`);
  return { inv: inv.json.id, plan: plan.json.id, pay: pay.json.id };
}

async function main() {
  await reset();
  let a = await seedA();

  // ── R-TENANT: `tenancy by user.tenantId` + `Invoice with tenantOwned` ──────
  const T = "tenancy: Invoice tenantOwned (floor = caller's tenantId)";
  await expectStatus(T, "B getById A's invoice → 404", call("B", "GET", `/api/invoices/${a.inv}`), 404);
  const bl = await call("B", "GET", "/api/invoices");
  rec(T, "B list invoices sees none of A's", bl.status === 200 && bl.json?.total === 0 && !(bl.json?.items ?? []).some((x) => x.id === a.inv), `status ${bl.status} body ${bl.text.slice(0, 160)}`);
  const bf = await call("B", "GET", "/api/invoices/by_number/A-INV");
  rec(T, "B find by_number (declared criterion) sees none of A's", bf.status === 200 && Array.isArray(bf.json) && bf.json.length === 0, `status ${bf.status} body ${bf.text.slice(0, 160)}`);
  await expectStatus(T, "B update A's invoice → 404", call("B", "POST", `/api/invoices/${a.inv}/update`, { number: "HACK", amountDue: 1 }), 404);
  await expectStatus(T, "B defer A's invoice → 404", call("B", "POST", `/api/invoices/${a.inv}/defer`, { reason: "x" }), 404);
  await expectStatus(T, "B owed A's invoice → 404", call("B", "POST", `/api/invoices/${a.inv}/owed`, {}), 404);
  await expectStatus(T, "B writeOff A's invoice → 404", call("B", "POST", `/api/invoices/${a.inv}/write_off`, {}), 404);
  await expectStatus(T, "B destroy A's payment → 404", call("B", "DELETE", `/api/payments/${a.pay}`), 404);
  await expectStatus(T, "B destroy A's invoice → 404 (not 409/204)", call("B", "DELETE", `/api/invoices/${a.inv}`), 404);
  const after = await call("A", "GET", `/api/invoices/${a.inv}`);
  rec(T, "A's invoice unchanged after B's refused writes", after.status === 200 && after.json?.number === "A-INV" && after.json?.amountDue === 100, `got ${after.status} ${after.text.slice(0, 160)}`);

  await reset();
  a = await seedA();
  const TP = "tenancy: Payment tenantOwned";
  await expectStatus(TP, "B getById A's payment → 404", call("B", "GET", `/api/payments/${a.pay}`), 404);
  const bp = await call("B", "GET", "/api/payments");
  rec(TP, "B list payments sees none of A's", bp.status === 200 && bp.json?.total === 0, `status ${bp.status} body ${bp.text.slice(0, 160)}`);
  await expectStatus(TP, "B update A's payment → 404", call("B", "POST", `/api/payments/${a.pay}/update`, { invoice: a.inv, amount: 9 }), 404);
  await expectStatus(TP, "B relink A's payment → 404", call("B", "POST", `/api/payments/${a.pay}/relink`, { to: a.inv }), 404);

  await reset();
  a = await seedA();
  // ── P-9: a refusal reveals nothing: a foreign id answers like an absent one ─
  const P9 = "P-9: foreign id indistinguishable from absent id";
  const foreign = await call("B", "GET", `/api/invoices/${a.inv}`);
  const absent = await call("B", "GET", `/api/invoices/${ABSENT}`);
  rec(P9, "same status and problem code", foreign.status === absent.status && foreign.json?.code === absent.json?.code, `foreign ${foreign.status}/${foreign.json?.code} vs absent ${absent.status}/${absent.json?.code}`);

  await reset();
  a = await seedA();
  // ── Reference admission: `invoice: Invoice id` on a tenantOwned Payment ────
  const RA = "tenancy: Payment.invoice references only the caller's Invoice rows";
  const bInv = await call("B", "POST", "/api/invoices", { number: "B-INV", amountDue: 7 });
  await expectStatus(RA, "B create payment pointing at A's invoice → 422", call("B", "POST", "/api/payments", { invoice: a.inv, amount: 1 }), 422);
  const bPay = await call("B", "POST", "/api/payments", { invoice: bInv.json?.id, amount: 1 });
  await expectStatus(RA, "B relink own payment to A's invoice → 422", call("B", "POST", `/api/payments/${bPay.json?.id}/relink`, { to: a.inv }), 422);
  await expectStatus(RA, "B workflow payInvoice on A's invoice → 422", call("B", "POST", "/api/workflows/pay_invoice", { inv: a.inv, amt: 1 }), 422);

  await reset();
  a = await seedA();
  // ── Mass assignment: the tenant is stamped from the principal, never the body
  const ST = "tenancy: tenantOwned stamps tenantId from the principal";
  const smug = await call("A", "POST", "/api/invoices", { number: "SMUGGLE", amountDue: 1, tenantId: "globex" });
  if (smug.status === 201) {
    const seen = await call("B", "GET", `/api/invoices/${smug.json.id}`);
    rec(ST, "body tenantId ignored: B cannot read A's row created with tenantId=globex", seen.status === 404, `B got ${seen.status}`);
  } else rec(ST, "create with an extra tenantId field", [201, 400, 422].includes(smug.status), `got ${smug.status}`);

  await reset();
  a = await seedA();
  // ── crossTenant Plan: visible across tenants (positive control) ────────────
  const CT = "tenancy: Plan crossTenant";
  await expectStatus(CT, "B reads A's plan → 200", call("B", "GET", `/api/plans/${a.plan}`), 200);

  await reset();
  a = await seedA();
  // ── Registry self-scope: Organization is `tenancy … of Organization` ───────
  const RG = "tenancy: registry Organization visible only as the caller's own tenant row";
  const org = await call("B", "POST", "/api/organizations", { name: "X" });
  rec(RG, "create organization → 201", org.status === 201, `got ${org.status}`);
  await expectStatus(RG, "B reads an organization whose id is not its tenant → 404", call("B", "GET", `/api/organizations/${org.json?.id}`), 404);

  await reset();
  a = await seedA();
  // ── R-REQUIRES: `operation writeOff() requires currentUser.role == "agent"` ─
  const RQ = 'requires: Invoice.writeOff requires currentUser.role == "agent"';
  await expectStatus(RQ, "visitor (same tenant) writeOff → 403", call("A_VISITOR", "POST", `/api/invoices/${a.inv}/write_off`, {}), 403);
  const wo = await call("A", "GET", `/api/invoices/${a.inv}`);
  rec(RQ, "row unchanged after refused writeOff", wo.json?.amountDue === 100, `amountDue ${wo.json?.amountDue}`);
  await expectStatus(RQ, "ladder order: requires before load (visitor on absent id → 403, not 404)", call("A_VISITOR", "POST", `/api/invoices/${ABSENT}/write_off`, {}), 403);
  await expectStatus(RQ, "visitor may still read (no read gate) → 200", call("A_VISITOR", "GET", `/api/invoices/${a.inv}`), 200);
  await expectStatus(RQ, "agent writeOff → 204", call("A", "POST", `/api/invoices/${a.inv}/write_off`, {}), 204);

  await reset();
  a = await seedA();
  // ── R-INVARIANT: `invariant amountNotNegative: amountDue >= 0` ──────────────
  const IV = "invariant: Invoice.amountNotNegative (amountDue >= 0)";
  const before = await call("A", "GET", "/api/invoices");
  await expectStatus(IV, "create amountDue -1 → 422", call("A", "POST", "/api/invoices", { number: "NEG", amountDue: -1 }), 422);
  const afterNeg = await call("A", "GET", "/api/invoices");
  rec(IV, "no row written on refused create", afterNeg.json?.total === before.json?.total, `total ${before.json?.total} → ${afterNeg.json?.total}`);
  await expectStatus(IV, "update amountDue -5 → 422", call("A", "POST", `/api/invoices/${a.inv}/update`, { number: "A-INV", amountDue: -5 }), 422);
  const kept = await call("A", "GET", `/api/invoices/${a.inv}`);
  rec(IV, "row unchanged after refused update", kept.json?.amountDue === 100, `amountDue ${kept.json?.amountDue}`);
  await expectStatus(IV, "create amountDue 0 (boundary) → 201", call("A", "POST", "/api/invoices", { number: "ZERO", amountDue: 0 }), 201);

  await reset();
  a = await seedA();
  // ── P-4 authn: no non-public entry answers without a valid principal ───────
  const AU = "authn: deployable auth: required";
  await expectStatus(AU, "null tenancy claim → 401", call("NULL_TENANT", "GET", "/api/invoices"), 401);
  await expectStatus(AU, "malformed credential → 400 or 401", call("MALFORMED", "GET", "/api/invoices"), [400, 401]);

  // ── x-org-context: a header-selected operating scope must not escape the tenant
  const OC = "tenancy: operating scope (x-org-context) cannot leave the caller's tenant";
  const oc = await call("B", "GET", "/api/invoices", undefined, { "x-org-context": "acme" });
  rec(OC, "B with x-org-context: acme sees none of A's invoices (403 or empty)", oc.status === 403 || (oc.status === 200 && oc.json?.total === 0), `status ${oc.status} body ${oc.text.slice(0, 160)}`);

  await reset();
  a = await seedA();
  // ── Wire: problem details on refusals ─────────────────────────────────────
  const W = "wire: 4xx answers are application/problem+json";
  const np = await call("B", "GET", `/api/invoices/${a.inv}`);
  rec(W, "404 content-type problem+json", np.ctype.includes("application/problem+json"), `got ${np.ctype}`);

  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  [${r.rule}] ${r.probe}${r.ok ? "" : `\n        ${r.detail}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} probes pass`);
  const out = process.argv.indexOf("--json");
  if (out > 0) (await import("node:fs")).writeFileSync(process.argv[out + 1], JSON.stringify(results, null, 1));
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => {
  console.error("HARNESS ERROR:", e.message, e.cause, e.stack);
  process.exit(2);
});
