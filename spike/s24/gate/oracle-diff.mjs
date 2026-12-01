#!/usr/bin/env node
// S24 spike: contract-edge differential against the node oracle.  Each case runs
// on a fresh reset + one seeded invoice; compares status and problem `code`.
//   node oracle-diff.mjs http://localhost:4100 http://localhost:4201 http://localhost:4202
const [oracle, ...others] = process.argv.slice(2);
const TOKEN = process.env.RESET_TOKEN ?? "s24tok";
const A = Buffer.from(JSON.stringify({ id: "11111111-1111-4111-8111-111111111111", tenantId: "acme", role: "agent" })).toString("base64");
const CASES = [
  ["update missing amountDue (full replace?)", "POST", "/api/invoices/{inv}/update", { number: "X" }],
  ["update stale If-Match", "POST", "/api/invoices/{inv}/update", { number: "X", amountDue: 1 }, { "if-match": '"9"' }],
  ["update malformed If-Match", "POST", "/api/invoices/{inv}/update", { number: "X", amountDue: 1 }, { "if-match": "abc" }],
  ["create wrong type amountDue", "POST", "/api/invoices", { number: "X", amountDue: "ten" }],
  ["create missing number", "POST", "/api/invoices", { amountDue: 1 }],
  ["create unknown extra field", "POST", "/api/invoices", { number: "X", amountDue: 1, bogus: 1 }],
  ["create amountDue 1.5", "POST", "/api/invoices", { number: "X", amountDue: 1.5 }],
  ["create amountDue > int32", "POST", "/api/invoices", { number: "X", amountDue: 3000000000 }],
  ["getById malformed id", "GET", "/api/invoices/not-a-uuid"],
  ["list pageSize 0", "GET", "/api/invoices?pageSize=0"],
  ["list page 2 of 1", "GET", "/api/invoices?page=2"],
  ["defer missing reason", "POST", "/api/invoices/{inv}/defer", {}],
  ["create text/plain body", "POST", "/api/invoices", "raw", { "content-type": "text/plain" }],
  ["PATCH collection", "PATCH", "/api/invoices", {}],
  ["unknown route", "GET", "/api/nope"],
  ["destroy referenced invoice", "DELETE", "/api/invoices/{inv}", undefined, {}, true],
  ["getById ETag", "GET", "/api/invoices/{inv}"],
];
async function req(base, m, path, body, hdr = {}) {
  const headers = { "x-dev-claims": A, ...hdr };
  const init = { method: m, headers };
  if (body !== undefined) {
    if (!headers["content-type"]) headers["content-type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const r = await fetch(base + path, init);
  const t = await r.text();
  let j;
  try { j = JSON.parse(t); } catch {}
  const extra = path.includes("ETag") ? "" : r.headers.get("etag") ?? "";
  return `${r.status}${j?.code ? " " + j.code : ""}${m === "GET" && j?.totalPages !== undefined ? " totalPages=" + j.totalPages : ""}${extra && m === "GET" && !path.includes("?") ? " etag=" + extra : ""}`;
}
async function run(base, c) {
  await fetch(`${base}/__test/reset`, { method: "POST", headers: { "x-test-reset-token": TOKEN } });
  const inv = JSON.parse(await (await fetch(`${base}/api/invoices`, { method: "POST", headers: { "x-dev-claims": A, "content-type": "application/json" }, body: JSON.stringify({ number: "S", amountDue: 5 }) })).text()).id;
  if (c[5]) await fetch(`${base}/api/payments`, { method: "POST", headers: { "x-dev-claims": A, "content-type": "application/json" }, body: JSON.stringify({ invoice: inv, amount: 1 }) });
  return req(base, c[1], c[2].replace("{inv}", inv), c[3], c[4]);
}
const rows = [];
for (const c of CASES) {
  const o = await run(oracle, c);
  const res = [];
  for (const b of others) res.push(await run(b, c));
  rows.push([c[0], o, ...res.map((r) => (r === o ? "=" : r))]);
}
console.log(`| case | oracle | ${others.join(" | ")} |\n|---|---|${others.map(() => "---|").join("")}`);
for (const r of rows) console.log(`| ${r.join(" | ")} |`);
const diverge = others.map((_, i) => rows.filter((r) => r[2 + i] !== "=").length);
console.log(`\ndivergent cases: ${diverge.join(" / ")} of ${rows.length}`);
