// The gates module of every aggregate of every corpus model that declares a
// gate, compiled inside the app the node backend generates for it.  No app
// ships the module yet, so this is what proves the builder covers the shapes
// the corpus has.  The apps' npm packages are not installed
// here: only errors IN a gates module count, and the generated modules it reads
// (classes, ids, value objects, services, stores) are the real ones.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderGatesModule } from "../../../src/generator/typescript/gates-builder.js";
import { contextFiles, nodeModuleResolver } from "../../../src/generator/typescript/layout.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import { callerGates } from "../../../src/ir/util/op-gates.js";
import { errorsIn } from "../../_helpers/generated-tsc.js";
import { buildLoomModel, enrichedContexts, generateSystemFiles } from "../../_helpers/index.js";

const DIR = path.resolve(__dirname, "../../fixtures/corpus");
const KIT = ["platform/row.ts", "platform/gate.ts"].map(
  (f) => [f, fs.readFileSync(path.resolve(__dirname, "../../../kit/node", f), "utf8")] as const,
);
// A model with events may carry the built-in dead letter, whose acts are gated.
const MAY_HAVE_A_GATE = /\brequires\b|\bmask unless\b|\bcrud\(|\bevent\b/;

const models = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith(".ddd"))
  .map((f) => [f.slice(0, -4), fs.readFileSync(path.join(DIR, f), "utf8")] as const)
  .filter(([, text]) => MAY_HAVE_A_GATE.test(text));

describe("the gates modules of the corpus compile", () => {
  let gated = 0;
  it.each(models)("%s", async (_name, text) => {
    const source = text.replaceAll("__PLATFORM__", "node");
    const contexts = enrichedContexts(await buildLoomModel(source));
    if (!contexts.some((c) => c.aggregates.some((a) => callerGates(a).length > 0))) return;
    gated++;
    const files = await generateSystemFiles(source);
    const tops = [...files.keys()].filter((p) => p.endsWith("/host/app.ts"));
    const errors: string[] = [];
    let modules = 0;
    for (const top of tops.map((p) => p.slice(0, -"host/app.ts".length))) {
      const app = new Map(
        [...files].flatMap(([p, t]) => (p.startsWith(top) ? [[p.slice(top.length), t]] : [])),
      );
      const hosted = contexts.filter((c) => app.has(contextFiles(c.name).repositoryPorts));
      const sink = new TsOutputMap("gates", nodeModuleResolver(hosted));
      for (const ctx of hosted)
        for (const agg of ctx.aggregates)
          if (!agg.isAbstract && app.has(contextFiles(ctx.name).aggregate(agg.name)))
            sink.set(contextFiles(ctx.name).aggregateGates(agg.name), renderGatesModule(agg, ctx));
      sink.assertFinal();
      for (const [p, t] of sink) app.set(p, t);
      for (const [p, t] of KIT) app.set(p, t);
      modules += sink.size;
      errors.push(...errorsIn(app, [...sink.keys()]));
    }
    expect(errors).toEqual([]);
    expect(modules, "no gates module was compiled").toBeGreaterThan(0);
  });
  it("reaches every gated model", () => {
    expect(gated).toBeGreaterThanOrEqual(78);
  });
});
