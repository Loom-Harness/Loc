// Declares today's plural for every aggregate and entity part in a `.ddd` file.
// usage: node add-language-terms.mjs <file.ddd>...   (rewrites in place)
import { readFileSync, writeFileSync } from "node:fs";
import { AstUtils, EmptyFileSystem, URI } from "langium";
import { createDddServices } from "../out/language/ddd-module.js";
import { plural } from "../out/util/naming.js";

const { shared } = createDddServices(EmptyFileSystem);
let n = 0;
for (const file of process.argv.slice(2)) {
  const src = readFileSync(file, "utf8");
  const doc = shared.workspace.LangiumDocumentFactory.fromString(
    src,
    URI.parse(`memory:/${n++}.ddd`),
  );
  const root = doc.parseResult.value;
  if (doc.parseResult.parserErrors.length) continue;
  const have = new Set();
  const names = new Set();
  for (const node of AstUtils.streamAst(root)) {
    if (node.$type === "LanguageTerm") have.add(node.name);
    if (["Aggregate", "EntityPart", "Workflow", "Projection"].includes(node.$type))
      names.add(node.name);
  }
  const terms = [...names].filter((x) => !have.has(x));
  if (!terms.length) continue;
  const block = `language Domain {\n${terms.map((t) => `  term ${t} { plural: ${plural(t)} }`).join("\n")}\n}\n`;
  // Appended at the end: line numbers in diagnostics, traces and source maps stay put.
  writeFileSync(file, `${src.replace(/\n*$/, "\n")}\n${block}`);
}
