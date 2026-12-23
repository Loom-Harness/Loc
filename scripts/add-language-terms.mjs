// Declares today's plural for every aggregate, part, workflow and projection in
// a `.ddd` file (those a macro writes included), and for every operation of a
// model whose api spells its routes `urlStyle: resource`.
// usage: node add-language-terms.mjs <file.ddd>...   (rewrites in place)
import { readFileSync, writeFileSync } from "node:fs";
import { AstUtils, EmptyFileSystem, URI } from "langium";
import { createDddServices } from "../out/language/ddd-module.js";
import { BUILTIN_AGGREGATES } from "../out/util/builtin-aggregates.js";

// The regular English plural: what generated names used before they were declared.
const plural = (s) =>
  /[^aeiou]y$|^y$/.test(s) ? `${s.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/.test(s) ? `${s}es` : `${s}s`;

const { shared } = createDddServices(EmptyFileSystem);
let n = 0;
for (const file of process.argv.slice(2)) {
  const src = readFileSync(file, "utf8");
  // Fixture templates hold `__PLATFORM__`-style placeholders; parse them filled in.
  const parsable = src
    .replace(/__PLATFORM__/g, "node")
    .replace(/__FRAMEWORK__/g, "")
    .replace(/__DESIGN__/g, "shadcn")
    .replace(/__[A-Z]+__/g, "static");
  const doc = shared.workspace.LangiumDocumentFactory.fromString(
    parsable,
    URI.parse(`memory:/${n++}.ddd`),
  );
  // Building runs the macro expander, so what a macro declares is named too.
  shared.workspace.LangiumDocuments.addDocument(doc);
  await shared.workspace.DocumentBuilder.build([doc], { validation: false });
  const root = doc.parseResult.value;
  if (doc.parseResult.parserErrors.length) {
    console.log(`unparsed ${file}`);
    continue;
  }
  const have = new Set(BUILTIN_AGGREGATES.map((b) => b.name));
  const names = new Set();
  const kinds = ["Aggregate", "EntityPart", "Workflow", "Projection"];
  if (/urlStyle:\s*resource/.test(src)) kinds.push("Operation");
  for (const node of AstUtils.streamAst(root)) {
    if (node.$type === "LanguageTerm") have.add(node.name);
    if (kinds.includes(node.$type) && node.name) names.add(node.name);
  }
  const terms = [...names].filter((x) => !have.has(x));
  await shared.workspace.DocumentBuilder.update([], [doc.uri]);
  if (!terms.length) continue;
  const block = `language Domain {\n${terms.map((t) => `  term ${t} { plural: ${plural(t)} }`).join("\n")}\n}\n`;
  // Appended at the end: line numbers in diagnostics, traces and source maps stay put.
  // A trailing `// loom-test-source:` marker has to stay the last line.
  const marker = /\n\/\/ loom-test-source: \S+\s*$/.exec(src)?.[0] ?? "";
  const body = src.slice(0, src.length - marker.length).replace(/\n*$/, "\n");
  writeFileSync(file, `${body}\n${block}${marker.slice(1)}`);
}
