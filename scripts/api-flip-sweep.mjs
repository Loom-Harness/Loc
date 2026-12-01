// The `api X from S` → explicit-macro sweep — one half of the #4057 parity
// gate.  It copies a corpus directory and rewrites every `api X from S` into
// the explicit pair the flip desugars it to:
//
//   api X from S                  →  api X with scaffoldApi(of: S)
//   api X with m(...) from S { …} →  api X with m(...), scaffoldApi(of: S) { … }
//   context C { … }   (C in S)    →  context C with scaffoldHandlers { … }
//
// The rewrite splices source text at AST offsets (parse only, no
// validation), so every other byte of the model is kept.  Feed both corpora
// to `scripts/route-table.mjs` and diff the two tables: a zero diff is the
// gate each parity PR, and the flip itself, is held to (ruling 599).
//
//   node scripts/api-flip-sweep.mjs <srcDir> <outDir>

import fs from "node:fs";
import path from "node:path";
import { EmptyFileSystem } from "langium";
import { createDddServices } from "../out/language/ddd-module.js";

const [srcDir, outDir] = process.argv.slice(2);
if (!srcDir || !outDir) {
  console.error("usage: node scripts/api-flip-sweep.mjs <srcDir> <outDir>");
  process.exit(2);
}

const services = createDddServices(EmptyFileSystem).Ddd;
const parser = services.parser.LangiumParser;

/** Rewrite one source text; returns { text, apis, contexts }. */
export function sweep(text) {
  const ast = parser.parse(text).value;
  const edits = [];
  let apis = 0;
  const contexts = new Set();
  const subdomains = new Map();
  for (const sys of ast.systems ?? []) {
    for (const sd of sys.subdomains ?? []) subdomains.set(sd.name, sd);
  }
  const walk = (node, fn) => {
    fn(node);
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("$")) continue;
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c === "object" && c.$type) walk(c, fn);
      } else if (v && typeof v === "object" && v.$type) walk(v, fn);
    }
  };
  walk(ast, (n) => {
    if (n.$type === "Subdomain") subdomains.set(n.name, n);
  });
  walk(ast, (n) => {
    if (n.$type !== "Api" || !n.source) return;
    const srcName = n.source.$refText;
    const cst = n.$cstNode;
    const head = text.slice(cst.offset, cst.end);
    const fromRe = new RegExp(`\\s+from\\s+${srcName}\\b`);
    const m = fromRe.exec(head);
    if (!m) throw new Error(`api ${n.name}: no 'from ${srcName}' in its header`);
    const fromStart = cst.offset + m.index;
    const fromEnd = fromStart + m[0].length;
    edits.push({ start: fromStart, end: fromEnd, text: "" });
    const insertAt = n.withClause ? n.withClause.$cstNode.end : null;
    if (insertAt !== null) {
      edits.push({ start: insertAt, end: insertAt, text: `, scaffoldApi(of: ${srcName})` });
    } else {
      // after the name token
      const nameIdx = head.indexOf(n.name, head.indexOf("api") + 3);
      const at = cst.offset + nameIdx + n.name.length;
      edits.push({ start: at, end: at, text: ` with scaffoldApi(of: ${srcName})` });
    }
    apis++;
    const sd = subdomains.get(srcName);
    for (const ctx of sd?.contexts ?? []) {
      if (contexts.has(ctx)) continue;
      contexts.add(ctx);
      const calls = ctx.withClause?.calls ?? [];
      if (calls.some((c) => c.name === "scaffoldHandlers")) continue;
      if (ctx.withClause) {
        const at = ctx.withClause.$cstNode.end;
        edits.push({ start: at, end: at, text: ", scaffoldHandlers" });
      } else {
        const c = ctx.$cstNode;
        const ctxHead = text.slice(c.offset, c.end);
        const nameIdx = ctxHead.indexOf(ctx.name, ctxHead.indexOf("context") + 7);
        const at = c.offset + nameIdx + ctx.name.length;
        edits.push({ start: at, end: at, text: " with scaffoldHandlers" });
      }
    }
  });
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return { text: out, apis, contexts: contexts.size };
}

fs.mkdirSync(outDir, { recursive: true });
let files = 0;
let apis = 0;
let ctxs = 0;
for (const f of fs.readdirSync(srcDir)) {
  const from = path.join(srcDir, f);
  if (fs.statSync(from).isDirectory()) continue;
  let text = fs.readFileSync(from, "utf8");
  if (f.endsWith(".ddd")) {
    const r = sweep(text);
    if (r.apis > 0) files++;
    apis += r.apis;
    ctxs += r.contexts;
    text = r.text;
  }
  fs.writeFileSync(path.join(outDir, f), text, "utf8");
}
console.log(`swept ${files} files: ${apis} apis, ${ctxs} contexts`);
