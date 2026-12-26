// `has softDelete` applies `softDeletable` to its host when nothing else does,
// so the operations always have the state they set and the filter that hides a
// deleted row.  The written pair stays valid and generates the same files.

import { describe, expect, it } from "vitest";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (aggregates: string, context = "has handlers") => `
system S {
  subdomain D { context C ${context} { ${aggregates} } }
  api X has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: X port: 4000 }
}
language Domain { term Note { plural: Notes } term Memo { plural: Memos } }`;

async function note(aggregates: string, context?: string) {
  const loom = await buildLoomModel(model(aggregates, context));
  return loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === "Note")!;
}
const fields = (a: Awaited<ReturnType<typeof note>>) => a.fields.map((f) => f.name);

describe("`has softDelete` without `is softDeletable`", () => {
  it("generates what the written pair generates", async () => {
    const files = (is: string) =>
      generateSystemFiles(
        model(`aggregate Note is ${is}optimisticallyConcurrent has softDelete { text: string }`),
      );
    const [alone, pair] = await Promise.all([files(""), files("softDeletable, ")]);
    const repository = [...alone].find(([p]) => p.endsWith("note.repository.ts"))![1];
    expect(repository).toContain("isDeleted");
    // The two sources differ, so only a file quoting the source may.
    for (const [path, text] of pair) expect(alone.get(path), path).toBe(text);
  });

  it("applies the capability once where the context gives it", async () => {
    for (const context of ["is softDeletable has handlers", "has softDelete, handlers"]) {
      const agg = await note(
        "aggregate Note has softDelete { text: string }".replace(
          "has softDelete ",
          context.startsWith("is") ? "has softDelete " : "",
        ),
        context,
      );
      expect(fields(agg).filter((f) => f === "isDeleted")).toHaveLength(1);
      expect(loweredAggregate(agg).contextFilters).toHaveLength(1);
    }
  });

  it("leaves it to the base that has it", async () => {
    const agg = await note(
      `abstract aggregate Memo is softDeletable { text: string }
       aggregate Note extends Memo has softDelete { n: int }`,
    );
    expect(loweredAggregate(agg).contextFilters?.length ?? 0).toBeLessThanOrEqual(1);
    expect(fields(agg).filter((f) => f === "isDeleted").length).toBeLessThanOrEqual(1);
  });

  it("keeps an `isDeleted` the author declared", async () => {
    const agg = await note("aggregate Note has softDelete { text: string  isDeleted: bool }");
    expect(fields(agg).filter((f) => f === "isDeleted")).toHaveLength(1);
    expect(fields(agg)).toContain("deletedAt");
  });
});
