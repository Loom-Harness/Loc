// The gates module of every aggregate of every corpus model that declares a
// gate, compiled inside the app the node backend generates for it.  The apps' npm
// packages are not installed here: only errors IN a gates module count.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isGatesFile } from "../../../src/generator/typescript/layout.js";
import { callerGates } from "../../../src/ir/util/op-gates.js";
import { errorsIn } from "../../_helpers/generated-tsc.js";
import { buildLoomModel, enrichedContexts, generateSystemFiles } from "../../_helpers/index.js";

const DIR = path.resolve(__dirname, "../../fixtures/corpus");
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
      const own = [...app.keys()].filter(isGatesFile);
      modules += own.length;
      errors.push(...errorsIn(app, own));
    }
    expect(errors).toEqual([]);
    expect(modules, "no gates module was compiled").toBeGreaterThan(0);
  });
  it("reaches every gated model", () => {
    expect(gated).toBeGreaterThanOrEqual(78);
  });
});
