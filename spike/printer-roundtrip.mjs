// Whole-file printer round-trip over every tracked .ddd: print(parse(f)) → reparse.
// Measures why the sweeps splice spans instead of reprinting nodes.
//   node spike/printer-roundtrip.mjs > spike/out/printer-roundtrip.json
import { execSync } from "node:child_process";
import fs from "node:fs";
import { EmptyFileSystem } from "langium";
import { URI } from "vscode-uri";
import { createDddServices } from "../out/language/ddd-module.js";
import { joinDecls, printStructural } from "../out/language/print/index.js";

const files = execSync("git ls-files '*.ddd'", { encoding: "utf8" }).trim().split("\n");
let i = 0;
async function parse(text) {
  const services = createDddServices(EmptyFileSystem).Ddd;
  // parser only: no linking and no macro expansion, so the printed text is the authored model
  return { parseResult: services.parser.LangiumParser.parse(text) };
}
const comments = (t) => (t.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) ?? []).length;
const res = { files: 0, sourceParseErr: 0, printThrew: 0, reparseErr: 0, notIdempotent: 0, textIdentical: 0, commentsBefore: 0, commentsAfter: 0, filesLosingComments: 0, throwReasons: {} , reparseSamples: [] };
for (const f of files) {
  const src = fs.readFileSync(f, "utf8").replaceAll("__PLATFORM__", "node");
  const d = await parse(src);
  res.files++;
  if (d.parseResult.parserErrors.length || d.parseResult.lexerErrors.length) { res.sourceParseErr++; continue; }
  let out;
  try { const m = d.parseResult.value; out = joinDecls([...m.imports.map((x) => x.$cstNode.text), ...m.members.map(printStructural)]) + "\n"; } catch (e) { res.printThrew++; const k = String(e.message).slice(0, 80); res.throwReasons[k] = (res.throwReasons[k] ?? 0) + 1; continue; }
  if (out.trim() === src.trim()) res.textIdentical++;
  res.commentsBefore += comments(src); res.commentsAfter += comments(out);
  if (comments(out) < comments(src)) res.filesLosingComments++;
  const d2 = await parse(out);
  if (d2.parseResult.parserErrors.length || d2.parseResult.lexerErrors.length) { res.reparseErr++; if (res.reparseSamples.length < 15) res.reparseSamples.push({ f, err: d2.parseResult.parserErrors[0]?.message?.slice(0, 120) }); continue; }
  let out2; try { const m2 = d2.parseResult.value; out2 = joinDecls([...m2.imports.map((x) => x.$cstNode.text), ...m2.members.map(printStructural)]) + "\n"; } catch { res.notIdempotent++; continue; }
  if (out2 !== out) res.notIdempotent++;
}
console.log(JSON.stringify(res, null, 1));
