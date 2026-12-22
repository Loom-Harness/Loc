// One-off codemod for #7712: wraps the source a test hands the parser in
// `withPlurals(…)`, so a composed model declares its plurals.
// usage: node scripts/wrap-with-plurals.mjs <file.ts>...
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const PARSERS = new Set(
  (
    process.env.PARSERS ??
    "generateSystemFiles,generateSystemFilesPyRoles,generateSystemFilesOnBackends,generateSystemFilesOnBackendsPyRoles,generateSystemFilesUnchecked,generateSystemResult,generateBackendFiles,generateSystemFilesWithSourceText,generateEvolvedSystemFiles,generateBackendFromSource,parseString,parseValid,parse,parseRaw,parseRawResult,buildLoomModel,buildLoomModelUnchecked,buildHostedModel"
  ).split(","),
);

for (const file of process.argv.slice(2)) {
  const src = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  const edits = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const arg = node.arguments[0];
      if (
        PARSERS.has(node.expression.text) &&
        arg &&
        !ts.isArrayLiteralExpression(arg) &&
        !ts.isObjectLiteralExpression(arg) &&
        !/^withPlurals\(/.test(arg.getText(sf))
      )
        edits.push([arg.getStart(sf), "withPlurals("], [arg.getEnd(), ")"]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!edits.length) {
    console.log(`no-site ${file}`);
    continue;
  }
  let out = src;
  // Insert from the back; at one offset the closing paren goes in first.
  for (const [at, ins] of edits.sort((a, b) => b[0] - a[0] || (a[1] === ")" ? -1 : 1)))
    out = out.slice(0, at) + ins + out.slice(at);
  if (!/_helpers\/plurals\.js"/.test(out)) {
    let rel = path.relative(path.dirname(file), "test/_helpers/plurals.js");
    if (!rel.startsWith(".")) rel = `./${rel}`;
    out = `import { withPlurals } from "${rel}";\n${out}`;
  }
  writeFileSync(file, out);
}
