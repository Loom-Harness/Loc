// Declares today's plurals inside the inline `.ddd` models of test files: each
// string or template literal that holds a whole model and declares an
// aggregate, part, workflow or projection gets a `language` block at its end.
// usage: node scripts/add-language-terms-inline.mjs <file.ts>...
import { readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";

const plural = (s) =>
  /[^aeiou]y$|^y$/.test(s) ? `${s.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/.test(s) ? `${s}es` : `${s}s`;
const DECL = /\b(?:aggregate|entity|workflow|projection)\s+([A-Z]\w*)/g;

for (const file of process.argv.slice(2)) {
  const src = readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  const edits = [];
  const visit = (node) => {
    let parts;
    if (ts.isStringLiteralLike(node)) parts = [node.text];
    else if (ts.isTemplateExpression(node))
      parts = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
    if (parts) {
      const text = parts.join(" ").replace(/\/\/[^\n]*/g, "");
      const bare = text.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
      const open = bare.split("{").length;
      const whole = open === bare.split("}").length && open > 1;
      const names = [...new Set([...bare.matchAll(DECL)].map((m) => m[1]))];
      if (
        whole &&
        names.length &&
        /^\s*(?:import\b[^\n]*\n\s*)*(?:version \d+\s*)?(?:system|subdomain|context|valueobject|enum|requirement)\b/.test(
          bare,
        ) &&
        !/\blanguage\s+\w+\s*\{/.test(bare) &&
        ts.isStringLiteralLike(node) !== undefined
      ) {
        const block = `language Domain { ${names.map((n) => `term ${n} { plural: ${plural(n)} }`).join(" ")} }`;
        const end = node.getEnd() - 1;
        const quote = src[end];
        edits.push([end, quote === "`" ? `\n${block}\n` : `\\n${block}`]);
      }
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!edits.length) continue;
  let out = src;
  for (const [at, ins] of edits.sort((a, b) => b[0] - a[0]))
    out = out.slice(0, at) + ins + out.slice(at);
  writeFileSync(file, out);
  console.log(`${file} ${edits.length}`);
}
