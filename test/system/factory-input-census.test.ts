// The create input a factory call `Agg.create(…)` may name is decided twice:
// the phase-④ argument gates read it off the AST (`factoryInputNames`,
// `src/language/factory-call.ts`) because the language layer may not import the
// IR, and every backend's emitted `create` takes the enriched IR's
// `createInputFields` (`src/ir/enrich/wire-projection.ts`).  When the two
// disagree, a call the emitted factory needs is refused at the call site, and a
// macro that has to pass the gate drops the fields the factory requires — a
// TPH concrete's scaffolded create left its abstract base's columns out of the
// insert and answered 500.
//
// This census holds the AST answer to the IR one for every constructible,
// state-based aggregate of every shipped model: each IR create-input field is a
// name the AST gates admit.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { createInputFields, isConstructible } from "../../src/ir/enrich/wire-projection.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { factoryInputNames } from "../../src/language/factory-call.js";
import { type Aggregate, isAggregate, isBoundedContext } from "../../src/language/generated/ast.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, trackedDddFiles } from "../_helpers/ddd-corpus.js";
import { parseString } from "../_helpers/parse.js";

describe("factory input census", () => {
  it("the AST factory-call gates admit every field the emitted factory takes", async () => {
    const drift: string[] = [];
    let checked = 0;
    let concretes = 0;
    for (const file of trackedDddFiles().filter(
      (f) =>
        f.startsWith("test/fixtures/corpus/") ||
        f.startsWith("examples/") ||
        f.startsWith("web/src/examples/"),
    )) {
      const { model, errors } = await parseString(dddSourceOf(file), { validate: true });
      if (errors.length > 0) continue;
      const astAggs = new Map<string, Aggregate>();
      for (const n of AstUtils.streamAllContents(model)) {
        if (!isBoundedContext(n)) continue;
        for (const m of n.members) if (isAggregate(m)) astAggs.set(`${n.name}.${m.name}`, m);
      }
      const loom = enrichLoomModel(lowerModel(model));
      for (const ctx of allContexts(loom)) {
        for (const agg of ctx.aggregates) {
          if (agg.isAbstract || agg.persistedAs === "eventLog" || !isConstructible(agg)) continue;
          const ast = astAggs.get(`${ctx.name}.${agg.name}`);
          if (!ast) continue;
          checked++;
          if (agg.extendsAggregate) concretes++;
          const admitted = new Set(factoryInputNames(ast));
          const refused = createInputFields(agg)
            .map((f) => f.name)
            .filter((n) => !admitted.has(n));
          if (refused.length > 0) drift.push(`${file}: ${ctx.name}.${agg.name} [${refused}]`);
        }
      }
    }
    expectReach("constructible aggregates", checked, 550);
    expectReach("constructible extends-concretes", concretes, 28);
    expect(drift).toEqual([]);
  }, 300_000);
});
