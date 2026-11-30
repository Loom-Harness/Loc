// Window-2 dry-run sweeps whose NEW form parses on today's main.  Span-splices raw text
// (no reprint), so comments and layout survive; the same code runs over .ddd, inline
// test models in test/**/*.ts and docs ```ddd blocks.
//   node spike/sweep.mjs <repo-copy-root> <sweep-id> > counts.json
// sweep ids:
//   extern-infix    row 14 (ruling 262), handler half: `extern commandHandler F(..): T;`
//                   → `commandHandler F(..) extern: T;`  (CallableSigModifiers position)
//   dir-layout      row 19 (ruling 208): delete `directoryLayout: <x>` from deployables
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [root, id] = process.argv.slice(2);
const files = execSync("git ls-files '*.ddd' 'test/*.ts' 'docs/*.md' '*.md' src/cli/new-templates.ts", { cwd: root, encoding: "utf8" })
  .trim().split("\n").filter((f) => !f.startsWith("spike/"));

const SWEEPS = {
  "extern-infix": (t) => {
    let n = 0, skipped = 0;
    // `[private ]extern (command|query)Handler Name(<params, no nested parens>)` → move `extern` after `)`
    const out = t.replace(/\b(private\s+)?extern(\s+)(commandHandler|queryHandler)(\s+\w+\s*\(([^()]|\([^()]*\))*\))/g,
      (_m, priv, _sp, kw, sig) => { n++; return `${priv ?? ""}${kw}${sig} extern`; });
    return { out, n, skipped };
  },
  "dir-layout": (t) => {
    let n = 0;
    const out = t.replace(/^([ \t]*)directoryLayout\s*:\s*\w+\s*,?[ \t]*\n/gm, () => { n++; return ""; })
      .replace(/,?\s*directoryLayout\s*:\s*\w+/g, () => { n++; return ""; });
    return { out, n, skipped: 0 };
  },
};
const sweep = SWEEPS[id];
if (!sweep) throw new Error(`unknown sweep ${id}`);
const per = {}; let total = 0;
for (const f of files) {
  const p = path.join(root, f);
  const t = fs.readFileSync(p, "utf8");
  const { out, n } = sweep(t);
  if (!n) continue;
  fs.writeFileSync(p, out);
  total += n;
  const b = f.endsWith(".ddd") ? (f.startsWith("test/fixtures/corpus/") ? "corpus" : "ddd") : f.endsWith(".md") ? "docs" : "testTs";
  per[b] = (per[b] ?? { files: 0, sites: 0 }); per[b].files++; per[b].sites += n;
}
console.log(JSON.stringify({ id, total, per }, null, 1));
