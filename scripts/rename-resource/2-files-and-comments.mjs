import { createRequire } from "node:module"; import { execSync } from "node:child_process"; import fs from "node:fs"; import path from "node:path";
const root = process.cwd(); const ts = createRequire(import.meta.url)("typescript");
const sh = (c) => execSync(c, { cwd: root, encoding: "utf8", maxBuffer: 1e9 });
const KEEP = new Set(["test/system/diagnostic-suggestion-parses.test.ts", "test/system/diagnostic-advice.test.ts", "test/system/reserved-type-names.data.ts"]);
const MOVES = [
  ["src/ir/util/resolve-datasource.ts", "src/ir/util/resolve-resource.ts"],
  ["src/ir/validate/checks/datasource-checks.ts", "src/ir/validate/checks/resource-coverage-checks.ts"],
  ["test/generator/typescript/hono-datasource-schema.test.ts", "test/generator/typescript/hono-resource-schema.test.ts"],
  ["test/ir/datasource-multiple-storages.test.ts", "test/ir/resource-multiple-storages.test.ts"],
  ["test/ir/resolve-datasource.test.ts", "test/ir/resolve-resource.test.ts"],
  ["test/system/datasource-isolation.test.ts", "test/system/resource-isolation.test.ts"],
  ["test/system/ir-types-optional/deployment/DataSourceIR.txt", "test/system/ir-types-optional/deployment/ResourceIR.txt"],
  ["test/system/ir-types-optional/lowered/LoweredDataSourceIR.txt", "test/system/ir-types-optional/lowered/LoweredResourceIR.txt"],
];
for (const [a, b] of MOVES) sh(`git mv ${a} ${b}`);
const PATHS = [["resolve-datasource", "resolve-resource"], ["datasource-checks", "resource-coverage-checks"], ["hono-datasource-schema", "hono-resource-schema"], ["datasource-multiple-storages", "resource-multiple-storages"], ["datasource-isolation", "resource-isolation"]];
for (const f of sh("git grep -lE 'resolve-datasource|datasource-checks|hono-datasource-schema|datasource-multiple-storages|datasource-isolation' -- . ':!test/fixtures'").trim().split("\n")) {
  const p = path.join(root, f); let t = fs.readFileSync(p, "utf8"); for (const [a, b] of PATHS) t = t.replaceAll(a, b); fs.writeFileSync(p, t);
}
// Comments: the same words, in prose.
const word = (s, f) => {
  const gen = /generator\/(java|dotnet)|platform\/java|test\//.test(f);
  return s.replace(/\b(an?) (`?)(dataSource)/g, "a $2$3").replace(/(?<![A-Za-z])((?:is|check|resolve|loaded|lowered|render|print|validate|checkDeployable|setDeployable|Resolved|Lowered)?)([dD])ataSource([A-Za-z]*)/g, (m, pre, d, post) =>
    gen && !pre && d === "D" && !/^(IR|Kind)/.test(post) ? m : `${pre}${d === "d" ? "r" : "R"}esource${post}`);
};
let n = 0; const left = [];
for (const f of sh("git ls-files src web/src test").split("\n").filter((f) => /\.(ts|tsx|mts|mjs)$/.test(f) && !f.startsWith("test/fixtures/") && !KEEP.has(f) && !f.includes("/generated/"))) {
  const p = path.join(root, f); const text = fs.readFileSync(p, "utf8"); if (!/dataSource/i.test(text)) continue;
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true); const ranges = new Map();
  const visit = (node) => { for (const c of node.getChildren(sf)) visit(c); if (node.kind <= ts.SyntaxKind.LastToken || node.getChildCount(sf) === 0) { for (const r of [...(ts.getLeadingCommentRanges(text, node.pos) ?? []), ...(ts.getTrailingCommentRanges(text, node.end) ?? [])]) ranges.set(r.pos, r); } };
  visit(sf); let out = text;
  for (const r of [...ranges.values()].sort((a, b) => b.pos - a.pos)) out = out.slice(0, r.pos) + word(out.slice(r.pos, r.end), f) + out.slice(r.end);
  if (out !== text) { fs.writeFileSync(p, out); n++; }
  out.split("\n").forEach((l, i) => { if (/dataSource/i.test(l) && !/Npgsql|EndpointDataSource|DbDataSource|[sS]pring|SPRING/.test(l)) left.push(`${f}:${i + 1}: ${l.trim().slice(0, 170)}`); });
}
console.log("comment files", n); console.log(left.join("\n"));
