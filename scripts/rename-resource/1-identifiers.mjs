// Renames the compiler's own dataSource names to resource, token by token.
// Run from the repository root; leaves text inside emitted strings alone and lists it.
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path";
const root = process.cwd(); const ts = createRequire(import.meta.url)("typescript");
const NAMES = new Map(Object.entries({
  dataSourceRefs: "resourceRefs", dataSources: "resources", dataSourceNames: "resourceNames",
  DataSourceIR: "ResourceIR", LoweredDataSourceIR: "LoweredResourceIR", loweredDataSource: "loweredResource",
  DataSourceKind: "ResourceKind", isDataSourceKind: "isResourceKind", ResolvedDataSource: "ResolvedResource",
  resolveDataSource: "resolveResource", resolveDataSourceConfig: "resolveResourceConfig",
  resolveDataSourceForAggregate: "resolveResourceForAggregate", dataSourceKindForAggregate: "resourceKindForAggregate",
  validateDataSourceCoverage: "validateResourceCoverage", checkDataSource: "checkResource",
  checkDeployableDataSources: "checkDeployableResources", dataSourceNamesSeen: "resourceNamesSeen",
  renderDataSourcesMd: "renderResourcesMd", printDataSource: "printResource",
  setDeployableDataSources: "setDeployableResources", deployableDataSources: "deployableResources",
  PyDataSourceLookup: "PyResourceLookup", DataSourceLookup: "ResourceLookup", dataSource: "resource",
}));
// These name the removed spelling on purpose, or a library's type of that name.
const KEEP = new Set(["test/system/diagnostic-suggestion-parses.test.ts", "test/system/diagnostic-advice.test.ts", "test/system/reserved-type-names.data.ts", "scripts/codemod-resources-clause.mjs", "scripts/codemod-split-tenancy.mjs"]);
const files = execSync("git ls-files src web/src test scripts kit packages", { cwd: root, encoding: "utf8", maxBuffer: 1e9 }).split("\n")
  .filter((f) => /\.(ts|tsx|mts|mjs)$/.test(f) && !f.includes("/generated/") && !f.startsWith("test/fixtures/") && !KEEP.has(f));
let changed = 0; const both = [], left = [];
for (const f of files) {
  const abs = path.join(root, f); const text = fs.readFileSync(abs, "utf8");
  if (!/dataSource/i.test(text)) continue;
  const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : undefined);
  const edits = [], ids = new Set();
  const visit = (n) => {
    if (ts.isIdentifier(n)) { ids.add(n.text); if (NAMES.has(n.text)) edits.push([n.getStart(), n.end, NAMES.get(n.text), n.text]); }
    else if (ts.isStringLiteral(n) && NAMES.has(n.text) && (ts.isLiteralTypeNode(n.parent) || ts.isElementAccessExpression(n.parent) || ts.isCallExpression(n.parent) || ts.isBinaryExpression(n.parent) || ts.isPropertyAssignment(n.parent) || ts.isArrayLiteralExpression(n.parent)))
      edits.push([n.getStart() + 1, n.end - 1, NAMES.get(n.text), n.text]);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  for (const [a, b] of new Map(edits.map((e) => [e[3], e[2]]))) if (ids.has(b)) both.push(`${f}: ${a} beside ${b}`);
  let out = text;
  for (const [s, e, to] of edits.sort((x, y) => y[0] - x[0])) out = out.slice(0, s) + to + out.slice(e);
  if (out !== text) { fs.writeFileSync(abs, out); changed++; }
  out.split("\n").forEach((l, i) => { if (/dataSource/i.test(l)) left.push(`${f}:${i + 1}: ${l.trim().slice(0, 140)}`); });
}
console.log("changed", changed);
console.log("both names in one file:\n" + both.join("\n"));
console.log("left:\n" + left.join("\n"));
