// node prototypes/7878-gates/corpus.mjs <i/n> <workDir> <node_modules>
// Converts every corpus model that has a gate and type-checks the result.
// Prints one line per model that does not convert cleanly, then the totals.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { lifecycleGates, operationGates } from "../../out/ir/util/op-gates.js";
import { applyGatedFunctions } from "../../out/platform/hono/shared/gated-functions-prototype.js";
import { contextsOf, enriched, generate, load } from "./model.mjs";

const [shard, of] = process.argv[2].split("/").map(Number);
const work = path.join(path.resolve(process.argv[3]), `s${shard}`);
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });
fs.symlinkSync(path.resolve(process.argv[4]), path.join(work, "node_modules"));
const dir = path.resolve(import.meta.dirname, "../../test/fixtures/corpus");
const loc = (t) => t.split("\n").filter((l) => l.trim() && !/^\s*(\/\/|\/?\*)/.test(l)).length;
const options = {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true, esModuleInterop: true, skipLibCheck: true, noEmit: true, erasableSyntaxOnly: true, types: ["node"],
};
const libs = new Map(); // parsed declarations, shared by every program
function errors(root, files) {
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getCurrentDirectory = () => root;
  host.getSourceFile = (f, v) => {
    if (!f.endsWith(".d.ts")) return read(f, v);
    if (!libs.has(f)) libs.set(f, read(f, v));
    return libs.get(f);
  };
  const names = [...files.keys()].filter((p) => p.endsWith(".ts") && !p.endsWith(".test.ts") && !/config\.ts$/.test(p));
  const program = ts.createProgram(names.map((p) => path.join(root, p)), options, host);
  return ts.getPreEmitDiagnostics(program)
    .map((d) => `${d.file ? path.relative(root, d.file.fileName) : ""}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ").slice(0, 160)}`);
}
const n = { withAGate: 0, clean: 0, brokenToday: 0, conversionThrew: 0, typeErrors: 0, linesToday: 0, linesAfter: 0 };
const all = fs.readdirSync(dir).filter((f) => f.endsWith(".ddd")).sort();
for (const f of all.filter((_, i) => i % of === shard)) {
  const file = path.join(work, f);
  fs.writeFileSync(file, fs.readFileSync(path.join(dir, f), "utf8").replaceAll("__PLATFORM__", "node"));
  const ast = await load(file);
  const ctxs = contextsOf(enriched(ast));
  const gated = ctxs.filter((c) => c.aggregates.some((a) =>
    [...a.operations.flatMap(operationGates), ...(a.creates ?? []).flatMap(lifecycleGates), ...(a.destroys ?? []).flatMap(lifecycleGates)].length));
  if (!gated.length) continue;
  n.withAGate++;
  const tree = generate(ast);
  const name = path.basename(f, ".ddd");
  let bad;
  for (const top of new Set([...tree.keys()].filter((p) => p.endsWith("host/app.ts")).map((p) => p.split("/")[0]))) {
    const today = new Map([...tree].filter(([p]) => p.startsWith(`${top}/`)).map(([p, t]) => [p.slice(top.length + 1), t]));
    let next = today;
    try {
      for (const c of ctxs) if ([...today.keys()].some((p) => p.endsWith("/dispatch.ts") || p.endsWith(".repository.ts")) && today.has(`${c.name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()}/repository-ports.ts`)) next = applyGatedFunctions(next, c);
    } catch (e) { n.conversionThrew++; bad = `THREW ${e.message.slice(0, 200)}`; break; }
    const write = (tag, files) => {
      const root = path.join(work, `${name}-${top}-${tag}`);
      for (const [p, t] of files) { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); }
      return errors(root, files);
    };
    const after = write("after", next);
    for (const [p, t] of today) if (p.endsWith(".ts")) n.linesToday += loc(t);
    for (const [p, t] of next) if (p.endsWith(".ts")) n.linesAfter += loc(t);
    if (after.length) {
      const before = write("today", today);
      if (before.length) { n.brokenToday++; bad = `BROKEN TODAY ${before[0]}`; }
      else { n.typeErrors++; bad = `${after.length} errors, first ${after[0]}`; }
      break;
    }
  }
  if (bad) console.log(`${name}: ${bad}`); else n.clean++;
}
console.log(JSON.stringify(n));
