// Re-keys the typing-differential registers: an entry for an inline test document is keyed by a
// hash of its text, which the codemods change.  Documents are matched by their order in the file
// (or, when the count differs, by their text without the renamed words).
//   node rekey.mjs <base-ref>      (run in the repo root)
import { execSync } from "node:child_process"; import { createHash } from "node:crypto"; import fs from "node:fs"; import path from "node:path"; import { createRequire } from "node:module";
const ts = createRequire(path.resolve("package.json"))("typescript"); const base = process.argv[2];
const hash = (t) => createHash("sha1").update(t).digest("hex").slice(0, 10);
const norm = (t) => t.replace(/\/\/.*$/gm, "").replace(/\b(is|has|optimisticallyConcurrent|versioned|auditable|timestamped|attributed|audited|changeAudited|org|orgs|tenant|tenants|organizationContext|currentTenant)\b/g, "").replace(/[\s,.`]+/g, "");
const first = (t) => t.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("//")) ?? "";
function balanced(t) { let d = 0; for (const c of t.replace(/"(?:[^"\\]|\\.)*"/g, '""')) { if (c === "{") d++; else if (c === "}" && --d < 0) return false; } return d === 0; }
function docs(src) { const out = []; const sf = ts.createSourceFile("x.ts", src, ts.ScriptTarget.Latest, true);
  const v = (n) => { if (ts.isNoSubstitutionTemplateLiteral(n) && /^(?:system|subdomain)\b|^import\s+"/.test(first(n.text)) && n.text.includes("{") && balanced(n.text) && !/__[A-Z][A-Z0-9_]*__/.test(n.text)) out.push(n.text); ts.forEachChild(n, v); }; v(sf); return out; }
const show = (f) => { try { return execSync(`git show ${base}:${f}`, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] }); } catch { return undefined; } };
const renamed = new Map(execSync(`git diff -M40% --diff-filter=R --name-status ${base} HEAD -- test`, { encoding: "utf8" }).trim().split("\n").filter(Boolean).map((l) => l.split("\t").slice(1)));
const maps = new Map(); let moved = 0; const lost = [];
function map(file) { if (maps.has(file)) return maps.get(file); const m = new Map(); maps.set(file, m); const nf = renamed.get(file) ?? file; const old = show(file); if (old === undefined || !fs.existsSync(nf)) return m;
  const a = docs(old), b = docs(fs.readFileSync(nf, "utf8")); const byN = new Map(b.map((t) => [norm(t), t]));
  a.forEach((t, i) => { const to = a.length === b.length ? b[i] : byN.get(norm(t)); if (to !== undefined) m.set(hash(t), [nf, hash(to)]); }); return m; }
for (const dir of ["test/system/typing-differential.legacy", "test/system/typing-differential.allowance"]) for (const name of fs.readdirSync(dir)) {
  const p = path.join(dir, name); const held = JSON.parse(fs.readFileSync(p, "utf8")); const out = {}; let to = name;
  for (const [k, v] of Object.entries(held)) { const m = /^(.+)#([0-9a-f]{10}) :: (.+)$/.exec(k); let nk = k; if (m) { const t = map(m[1]).get(m[2]); if (t) nk = `${t[0]}#${t[1]} :: ${m[3]}`; else lost.push(k); } out[nk] = v; to = `${nk.split(" :: ")[0].replaceAll("/", "__")}.json`; }
  if (to === name) continue; moved++; fs.rmSync(p); const txt = (v) => typeof v === "object" ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${JSON.stringify(x)}`).join(", ")}}` : JSON.stringify(v);
  fs.writeFileSync(path.join(dir, to), `{\n${Object.keys(out).sort().map((k) => `  ${JSON.stringify(k)}: ${txt(out[k])}`).join(",\n")}\n}\n`); }
console.log(`re-keyed ${moved} documents; ${lost.length} without a match`); for (const l of lost) console.log("  ", l);
