// Replay generated attack cases against a booted backend (BASE).
import { readFileSync } from "node:fs";
const [, , casesFile, BASE = "http://localhost:4400"] = process.argv;
const J = JSON.parse(readFileSync(casesFile, "utf8"));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const hdr = (p) => (p === "none" ? {} : p === "bad" ? { "x-dev-claims": "!!notb64json" } : { "x-dev-claims": b64(p) });
const A = J.principalA, B = J.principalB, NOBODY = { [J.claim]: null };
async function call(method, path, principal, body) {
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", ...hdr(principal) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const ABSENT = "00000000-0000-4000-8000-0000000000aa";
const seeded = {}; // agg -> {A: id}
const val = (t, who, ref) => t.kind === "id" ? ref(t.targetName, who) : t.kind === "optional" ? undefined : t.kind === "primitive" ? ({ string: "atk-" + who, int: 7, bool: true, decimal: 7 })[t.name] ?? "atk" : t.kind === "array" ? [] : undefined;
async function seed(agg, who) {
  seeded[agg] ??= {};
  if (seeded[agg][who]) return seeded[agg][who];
  const c = J.creates.find((x) => x.agg === agg);
  const body = {};
  for (const f of c.fields) body[f.name] = f.type.kind === "id" ? await seed(f.type.targetName, who) : val(f.type, who);
  const r = await call("POST", c.path, who === "A" ? A : B, body);
  if (r.status >= 300) throw new Error(`seed ${agg} as ${who}: ${r.status} ${JSON.stringify(r.body)}`);
  return (seeded[agg][who] = r.body.id);
}
const opBody = async (c, who, override = {}) => {
  const name = c.path.split("/").pop(); const ps = J.opParams[`${c.agg}.${name}`] ?? [];
  const o = {}; for (const p of ps) o[p.name] = p.name in override ? override[p.name] : p.type.kind === "id" ? await seed(p.type.targetName, who) : val(p.type, who); return o;
};
const bodyFor = async (c, who) => c.kind === "operation" ? opBody(c, who) : undefined;
const sig = (r) => `${r.status}|${r.body?.type ?? ""}|${r.body?.title ?? ""}|${r.body?.code ?? ""}`;
const results = [];
for (const c of J.cases) {
  let ok, got, note = "";
  try {
    const path = c.path.includes("{id}") && c.agg ? c.path.replace("{id}", await seed(c.agg, "A")) : c.path;
    switch (c.attack) {
      case "no-principal": { const r = await call(c.method, path.replace(/\{[^}]+\}/, ABSENT), NOBODY, c.method === "GET" ? undefined : {}); got = r.status; ok = r.status === 401; break; }
      case "malformed-credential": { const r = await call(c.method, path.replace(/\{[^}]+\}/, ABSENT), "bad", c.method === "GET" ? undefined : {}); got = r.status; ok = [400, 401].includes(r.status); break; }
      case "cross-tenant-by-id": { const r = await call(c.method, path, B, c.method === "GET" || c.method === "DELETE" ? undefined : await bodyFor(c, "B")); got = r.status; ok = r.status === 404; note = r.status === 404 ? "" : JSON.stringify(r.body).slice(0, 160); break; }
      case "absent-id": {
        const pb = c.method === "GET" || c.method === "DELETE" ? undefined : await bodyFor(c, "B");
        const x = await call(c.method, c.path.replace("{id}", ABSENT), B, pb);
        if (c.stance === "tenantOwned") { const y = await call(c.method, path, B, pb); got = `${sig(x)} vs ${sig(y)}`; ok = sig(x) === sig(y); }
        else { got = sig(x); ok = x.status === 404; }
        break;
      }
      case "refused-write-changes-nothing": {
        const before = await call("GET", c.path.split("/").slice(0, 4).join("/").replace("{id}", seeded[c.agg].A), A);
        await call(c.method, path, B, c.method === "DELETE" ? undefined : await bodyFor(c, "B"));
        const after = await call("GET", c.path.split("/").slice(0, 4).join("/").replace("{id}", seeded[c.agg].A), A);
        got = `${before.status}->${after.status}`; ok = before.status === 200 && JSON.stringify(before.body) === JSON.stringify(after.body); break;
      }
      case "crossTenant-visible": { const r = await call(c.method, path, B, c.method === "GET" || c.method === "DELETE" ? undefined : await bodyFor(c, "B")); got = r.status; ok = r.status !== 404; if (c.method === "DELETE") delete seeded[c.agg]; break; }
      case "cross-tenant-list-metamorphic": {
        const id = await seed(c.agg, "A"); const ra = await call("GET", c.path, A); const rb = await call("GET", c.path, B);
        const ids = (r) => JSON.stringify(r.body).includes(id);
        got = `A sees:${ids(ra)} B sees:${ids(rb)}`; ok = ids(ra) && !ids(rb); break;
      }
      case "foreign-ref-in-create": case "foreign-ref-in-operation": case "foreign-ref-in-body": {
        const mk = async (refVal) => {
          if (c.attack === "foreign-ref-in-create") { const cr = J.creates.find((x) => x.agg === c.agg); const b = {}; for (const f of cr.fields) b[f.name] = c.foreign.includes(f.name) ? refVal : f.type.kind === "id" ? await seed(f.type.targetName, "B") : val(f.type, "B"); return call("POST", c.path, B, b); }
          const b = {}; for (const p of c.params) b[p.name] = c.foreign.includes(p.name) ? refVal : p.type.kind === "id" ? await seed(p.type.targetName, "B") : val(p.type, "B");
          const pth = c.path.includes("{id}") ? c.path.replace("{id}", await seed(c.agg, "B")) : c.path;
          return call(c.method, pth, B, b);
        };
        const aRef = await seed(J.creates.find((x) => c.foreign.length && x)?.agg && (c.params ?? J.creates.find((x) => x.agg === c.agg).fields).find((p) => p.name === c.foreign[0]).type.targetName, "A");
        const foreign = await mk(aRef); const absent = await mk(ABSENT);
        got = `foreign ${sig(foreign)} vs absent ${sig(absent)}`; ok = foreign.status >= 400 && sig(foreign) === sig(absent); break;
      }
      case "cross-tenant-instance-list": case "cross-tenant-instance-by-key": {
        // No HTTP start route for a keyed workflow: seed one instance row of A directly.
        const inv = await seed("Invoice", "A");
        const { execSync } = await import("node:child_process");
        execSync(`psql -h 127.0.0.1 -p 5433 -U postgres primary -c "insert into billing.reviews(inv_id) values ('${inv}') on conflict do nothing"`);
        const p2 = c.path.replace("{id}", inv);
        const rb = await call("GET", p2, B);
        got = `${rb.status} ${JSON.stringify(rb.body).slice(0, 80)}`; ok = c.attack.endsWith("list") ? !JSON.stringify(rb.body).includes(inv) : rb.status === 404; break;
      }
      case "cross-tenant-file-download": {
        const fd = new FormData(); fd.append("file", new Blob(["tenant-A-secret"], { type: "text/plain" }), "a.txt");
        const up = await fetch(BASE + c.upload, { method: "POST", headers: hdr(A), body: fd }); const uj = await up.json().catch(() => ({}));
        const r = await call("GET", c.path.replace("{key}", uj.key ?? "x"), B);
        got = `upload ${up.status} key=${uj.key}; B download ${r.status} ${typeof r.body === "string" ? r.body.slice(0, 30) : ""}`; ok = r.status === 404; break;
      }
      default: ok = null; got = c.why ?? "n/a";
    }
  } catch (e) { ok = false; got = "ERR " + e.message.slice(0, 200); }
  results.push({ ok, promise: c.promise, attack: c.attack, kind: c.kind, m: c.method, path: c.path, got, note });
}
const tally = { pass: 0, fail: 0, skip: 0 };
for (const r of results) { tally[r.ok === null ? "skip" : r.ok ? "pass" : "fail"]++; if (!r.ok) console.log(r.ok === null ? "SKIP" : "FAIL", r.promise, r.attack, r.m, r.path, "→", r.got, r.note); }
console.log(JSON.stringify(tally));
