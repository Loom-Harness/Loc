// What the token pass cannot decide: two variables that end with one name, text in
// string literals, docs and `.ddd` comments.  Each exact edit fails when its text is gone.
import { execSync } from "node:child_process"; import fs from "node:fs";
const sh = (c) => execSync(c, { encoding: "utf8", maxBuffer: 1e9 }).trim().split("\n").filter(Boolean);
const edit = (f, pairs) => { let t = fs.readFileSync(f, "utf8"); for (const [a, b] of pairs) { if (!t.includes(a)) throw new Error(`${f}: no ${a}`); t = t.replaceAll(a, b); } fs.writeFileSync(f, t); };
const second = (f, a, b) => { let t = fs.readFileSync(f, "utf8"); const i = t.indexOf(a, t.indexOf(a) + 1); if (i < 0) throw new Error(`${f}: no second ${a}`); fs.writeFileSync(f, t.slice(0, i) + b + t.slice(i + a.length)); };
for (const f of ["test/_helpers/backend-system.ts", "test/_helpers/generate.ts"]) {
  second(f, "const resources = names.flatMap", "const resourceNames = names.flatMap");
  edit(f, [["resources: [${resources.join", "resources: [${resourceNames.join"]]);
}
edit("test/ir/databases.test.ts", [["(resources: string, resources: string)", "(resources: string, names: string)"], ["resources: [${resources}]", "resources: [${names}]"], ["SRC(resources, resources)", "SRC(resources, names)"]]);
edit("test/ir/name-collisions.test.ts", [["dataSources: [s, b]", "resources: [s, b]"]]);
edit("test/language/validation/validation.test.ts", [["/dataSource/.test(e)", "/resource/.test(e)"], ["/lists dataSource/", "/lists resource/"]]);
edit("src/diagnostics/messages/page.ts", [["`dataSource.  A", "`resource.  A"]]);
edit("src/language/ddd-validator.ts", [['guard("datasource"', 'guard("resource"']]);
// Strings and the remaining names in tests; Java's own `DataSource` and its settings stay.
const KEEP = new Set(["test/system/diagnostic-suggestion-parses.test.ts", "test/system/diagnostic-advice.test.ts", "test/system/reserved-type-names.data.ts", "test/language/parsing/keyword-field-member-access.test.ts"]);
const words = (t) => t.replaceAll("DataSourceIR", "ResourceIR").replaceAll("DataSourceKind", "ResourceKind").replaceAll("resolveDataSourceConfig", "resolveResourceConfig").replaceAll("apiDataSources", "apiResources").replaceAll("backendDataSources", "backendResources").replaceAll("dataSourceClauses", "resourceClauses").replace(/\b([Aa])n? dataSource\b/g, "$1 resource").replace(/\bdataSource(s?)\b/g, "resource$1").replace("// DataSource declaration", "// Resource declaration").replace("bound to a datasource", "bound to a resource").replace("backs the datasource", "backs the resource");
for (const f of sh("git ls-files test").filter((f) => /\.(ts|mjs)$/.test(f) && !f.startsWith("test/fixtures/") && !KEEP.has(f))) { const t = fs.readFileSync(f, "utf8"); const o = words(t); if (o !== t) fs.writeFileSync(f, o); }
for (const f of [...sh("git ls-files web/src/examples"), "test/fixtures/corpus/handler-payload-array-param.ddd",
  "docs/decisions/D-DOCUMENT-AXIS.md", "docs/decisions/D-GRANULARITY.md", "docs/decisions/D-STORAGE-SPLIT.md", "docs/generators.md", "docs/migrations.md", "docs/tools.md", "docs/workflow.md", "docs/architecture/diagnostic-catalog.md", "docs/language-reference/04-type-system.md", "docs/language-reference/14-apis-storage-resources-channels.md"].filter((f) => /\.(ddd|md)$/.test(f))) {
  const t = fs.readFileSync(f, "utf8"); const o = words(t).replaceAll("checkDataSource", "checkResource").replace("`storage`, `datasource`, `payload`", "`storage`, `resource`, `payload`"); if (o !== t) fs.writeFileSync(f, o);
}
edit("docs/architecture.md", [["`resource` (renamed from\n`dataSource`) says", "`resource` says"], ["`dataSource Name {", "`resource Name {"]]);
edit("docs/language-reference/14-apis-storage-resources-channels.md", [["validators/{datasource,channel}", "validators/{resource,channel}"]]);
edit("docs/loom-artifacts.md", [["renderDataSourcesMd", "renderResourcesMd"]]);
edit("docs/language-reference/01-lexical-structure.md", [["a DataSource clause key", "a `resource` clause key"]]);
edit("test/language/parsing/hard-position-ast.snapshot.json", [['"dataSourceRefs"', '"resourceRefs"']]);
// Comments where the swap repeats a word.
for (const f of sh("git grep -lE '`resource` .resource. |`resource`/`Resource`' -- src")) { const t = fs.readFileSync(f, "utf8"); fs.writeFileSync(f, t.replaceAll("`resource` (resource) ", "`resource` ").replaceAll("`resource`/`Resource`", "`Resource`")); }
