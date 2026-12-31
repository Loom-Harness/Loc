// Which ids a row stores is decided once, by the classifier of
// `src/ir/plan/ref-scope.ts`: every admission probe, seed order, foreign key and
// refusal derives from it.  The columns a row has are decided elsewhere, by
// `storedColumns`.  This census compares the two over every corpus fixture: an id
// column the classifier does not name is a reference no save checks.
//
// It also keeps the frozen emitters on `admittedFieldReferences`, the list that
// leaves out a reference inside a value object, and everything else off it: a
// frozen backend refuses that reference, and a live reader has to handle it.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { foldTenancyFor } from "../../src/ir/enrich/fold-tenancy.js";
import {
  type ReferenceHolder,
  referencePath,
  scopedReferences,
  storedReference,
  workflowHolders,
} from "../../src/ir/plan/ref-scope.js";
import { elementColumns, storedColumns } from "../../src/ir/plan/stored-columns.js";
import type { BoundedContextIR, TypeIR } from "../../src/ir/types/loom-ir.js";
import { withColumnNaming } from "../../src/ir/util/column-name.js";
import { tenantField } from "../../src/ir/util/tenant-field.js";
import { valueCollectionsFor } from "../../src/ir/util/value-collections.js";
import { expectReach } from "../_helpers/census-reach.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";
import { withPlurals } from "../_helpers/plurals.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

const repo = path.resolve(__dirname, "../..");
const corpus = path.join(repo, "test/fixtures/corpus");

const isId = (t: TypeIR): boolean =>
  t.kind === "id" ||
  (t.kind === "array" && isId(t.element)) ||
  (t.kind === "optional" && isId(t.inner));

/** `[<path>, <property>]` for each id the rows of `holder` have a column for. */
function idColumns(
  holder: Pick<ReferenceHolder, "name" | "fields">,
  ctx: BoundedContextIR,
): string[] {
  const own = holder.fields.flatMap((f) =>
    storedColumns(f, ctx, "state")
      .filter((c) => isId(c.type))
      .map((c) => `${[f.name, ...c.path].join(".")} at ${c.prop}`),
  );
  const listed = valueCollectionsFor(holder).flatMap((list) =>
    elementColumns(list.voName, ctx)
      .filter((c) => isId(c.type))
      .map((c) => `${[list.fieldName, ...c.path].join(".")} at ${list.tableConst}.${c.prop}`),
  );
  return [...own, ...listed].sort();
}

/** The same, as the classifier and `storedReference` name them. */
function named(holder: ReferenceHolder, ctx: BoundedContextIR): string[] {
  return scopedReferences({ ...holder, parts: [], contains: [] }, ctx)
    .map((r) => {
      const { list, prop } = storedReference(r, holder, ctx);
      return `${referencePath(r)} at ${list ? `${list.tableConst}.` : ""}${prop}`;
    })
    .sort();
}

describe("reference path census", () => {
  it("names every id column of every row", async () => {
    let nested = 0;
    const wrong: string[] = [];
    for (const f of fs.readdirSync(corpus).filter((n) => n.endsWith(".ddd"))) {
      const text = fs.readFileSync(path.join(corpus, f), "utf8");
      if (!text.includes("__PLATFORM__") || !/\bvalueObject\b/.test(text)) continue;
      const loom = await buildLoomModel(
        withPlurals(corpusSourceFor(f.replace(/\.ddd$/, ""), "node")),
      );
      for (const ctx of enrichedContexts(loom)) {
        const bare = { parts: [], contains: [], capabilities: [] };
        const holders: ReferenceHolder[] = [
          ...ctx.aggregates.flatMap((a) => {
            const tenant = tenantField(a);
            return [
              { ...a, fields: a.fields.filter((x) => x !== tenant) },
              ...a.parts.map((p) => ({ ...bare, name: p.name, fields: p.fields })),
            ];
          }),
          // A stored event is one json value: its state row alone has columns.
          ...ctx.workflows
            .filter((wf) => !wf.eventSourced)
            .flatMap((wf) => workflowHolders(wf, ctx).map((h) => ({ ...bare, ...h }))),
          ...ctx.projections
            .filter((p) => foldTenancyFor(p) !== undefined)
            .map((p) => ({ ...bare, name: p.name, fields: p.stateFields })),
        ];
        for (const h of holders) {
          const [columns, names] = withColumnNaming("reference-id", () => [
            idColumns(h, ctx),
            named(h, ctx),
          ]);
          nested += columns.filter((c) => c.split(" at ")[0]!.includes(".")).length;
          if (columns.join() !== names.join())
            wrong.push(`${f} ${ctx.name}.${h.name}: columns [${columns}], named [${names}]`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expectReach("id columns inside a value object", nested, 20);
  }, 300_000);

  it("only a frozen emitter asks for the references that are fields", () => {
    const files = fs
      .readdirSync(path.join(repo, "src"), { recursive: true, encoding: "utf8" })
      .map((p) => p.split(path.sep).join("/"))
      .filter((p) => p.endsWith(".ts") && p !== "ir/plan/ref-scope.ts");
    const naming = (name: string) =>
      files.filter((p) =>
        new RegExp(`\\b${name}\\b`).test(fs.readFileSync(path.join(repo, "src", p), "utf8")),
      );
    const frozen = /^generator\/(?:java|dotnet|python|elixir)\//;
    const fields = naming("admittedFieldReferences");
    expectReach("frozen readers", fields.length, 5);
    expect(fields.filter((p) => !frozen.test(p))).toEqual([]);
    expect(naming("admittedReferences").filter((p) => frozen.test(p))).toEqual([]);
  });
});
