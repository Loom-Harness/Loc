// node prototypes/7878-gates/measure.mjs: what the gates modules would add over
// the corpus on node, and which shapes the prototype does not cover.
import fs from "node:fs";
import path from "node:path";
import { nodeModuleResolver } from "../../out/generator/typescript/layout.js";
import { TsOutputMap } from "../../out/generator/typescript/ts-output.js";
import { gateReadsParam, gateReadsRow } from "../../out/ir/plan/gate-ladder.js";
import { canonicalCreate, canonicalDestroy } from "../../out/ir/util/canonical-lifecycle.js";
import { isMergePatchUpdate } from "../../out/ir/util/merge-patch.js";
import { lifecycleGates, operationGates } from "../../out/ir/util/op-gates.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "../../out/ir/util/walk.js";
import { renderGatesModule } from "../../out/platform/hono/shared/gate-prototype.js";
import { contextsOf, enriched, generate, load } from "./model.mjs";

const dir = path.resolve(import.meta.dirname, "../../test/fixtures/corpus");
const loc = (t) => t.split("\n").filter((l) => l.trim() && !/^\s*(\/\/|\/?\*)/.test(l)).length;
const [shard, of] = (process.argv[2] ?? "0/1").split("/").map(Number);
const n = {
  models: 0, unreadable: 0, modelsWithAGate: 0, aggregates: 0, aggregatesWithAGate: 0,
  operations: 0, gatedOperations: 0, gateReadsRow: 0, gateReadsParam: 0, gatesOnBothRungs: 0,
  gatedMergePatchUpdate: 0, midBodyRequires: 0, ownOperationCalls: 0,
  creates: 0, gatedCreates: 0, eventSourcedGatedCreates: 0, eventSourcedGatedOperations: 0, gatedDestroys: 0,
  proofLines: 0, functionLines: 0, functionLinesGatedAggregates: 0, proofLinesGatedAggregates: 0, generatedLines: 0,
};
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".ddd")).sort().filter((_, i) => i % of === shard);
const tmp = fs.mkdtempSync("/tmp/gates-");
for (const f of files) {
  const file = path.join(tmp, f);
  fs.writeFileSync(file, fs.readFileSync(path.join(dir, f), "utf8").replaceAll("__PLATFORM__", "node"));
  let ast;
  try { ast = await load(file); } catch { n.unreadable++; continue; }
  n.models++;
  let gatedModel = false;
  for (const [p, t] of generate(ast)) if (p.endsWith(".ts")) n.generatedLines += loc(t);
  const ctxs = contextsOf(enriched(ast));
  for (const ctx of ctxs) for (const agg of ctx.aggregates) {
    if (agg.isAbstract) continue;
    n.aggregates++;
    const es = agg.persistedAs === "eventLog";
    let gated = false;
    for (const op of agg.operations.filter((o) => o.visibility === "public")) {
      n.operations++;
      const gates = operationGates(op);
      for (const s of op.statements.slice(gates.length)) {
        walkStmtsDeep(s, (x) => { if (x.kind === "requires") n.midBodyRequires++; });
        walkStmtExprsDeep(s, (e) => { if (e.kind === "call" && e.callKind === "private-operation") n.ownOperationCalls++; });
      }
      if (!gates.length) continue;
      gated = true; n.gatedOperations++;
      const row = gates.filter(gateReadsRow).length;
      if (row) n.gateReadsRow++;
      if (row && row < gates.length) n.gatesOnBothRungs++;
      if (gates.some(gateReadsParam)) n.gateReadsParam++;
      if (isMergePatchUpdate(op)) n.gatedMergePatchUpdate++;
      if (es) n.eventSourcedGatedOperations++;
    }
    const create = canonicalCreate(agg);
    if (create) n.creates++;
    if (lifecycleGates(create).length) { gated = true; n.gatedCreates++; if (es) n.eventSourcedGatedCreates++; }
    if (lifecycleGates(canonicalDestroy(agg)).length) { gated = true; n.gatedDestroys++; }
    if (gated) { gatedModel = true; n.aggregatesWithAGate++; }
    for (const s of ["proof", "function"]) {
      const sink = new TsOutputMap("m", nodeModuleResolver(ctxs));
      sink.set("x/a.gates.ts", renderGatesModule(agg, ctx, s));
      const lines = loc(sink.get("x/a.gates.ts"));
      n[`${s}Lines`] += lines;
      if (gated) n[`${s}LinesGatedAggregates`] += lines;
    }
  }
  if (gatedModel) n.modelsWithAGate++;
}
fs.rmSync(tmp, { recursive: true });
console.log(JSON.stringify(n));
