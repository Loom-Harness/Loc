// `loom.requires-in-body`: a gate lives in the declaration header.  A
// `requires` statement in an operation / create / destroy body is an error
// wherever it sits; in a handler / workflow-create body it is an error before
// the first binding and legal after one.  The quick fix moves a leading run
// into the header, one `requires` clause per statement.

import { describe, expect, it } from "vitest";
import { buildValidateReport } from "../../../src/api/report.js";
import type { ModelPatch } from "../../../src/diagnostics/contract.js";
import { applyPatches } from "../../../src/language/model-patch.js";
import { parseString } from "../../_helpers/parse.js";

const system = (ctx: string) => `system S {
  subdomain D {
    context C {
${ctx}
    }
  }
}`;

async function codes(src: string) {
  const { diagnostics } = await parseString(src);
  return diagnostics.filter((d) => d.severity === 1).map((d) => d.code);
}

async function fixed(src: string): Promise<string> {
  const { doc, model, diagnostics } = await parseString(src);
  const report = buildValidateReport({
    modelPath: "m.ddd",
    langiumDiagnostics: diagnostics,
    doc,
    irDiagnostics: [],
    model,
  });
  const hint = report.diagnostics.find((d) => d.code === "loom.requires-in-body")?.fixHint;
  expect(hint, "no fixHint").toBeDefined();
  const applied = await applyPatches(src, [hint?.patch as ModelPatch]);
  expect(applied.errors).toEqual([]);
  return applied.text;
}

const ORDER = (op: string) =>
  system(`      aggregate Order {
        open: bool = true
        owner: string
${op}
      }`);

describe("loom.requires-in-body", () => {
  it("refuses a leading `requires` in an operation body and fixes it into the header", async () => {
    const src = ORDER(`        operation reopen() when not open {
          requires currentUser.isSystem
          requires owner != ""
          open := true
        }`);
    expect(await codes(src)).toEqual(["loom.requires-in-body", "loom.requires-in-body"]);
    const out = await fixed(src);
    expect(out).toContain(
      'operation reopen() requires currentUser.isSystem requires owner != "" when not open {',
    );
    expect(await codes(out)).toEqual([]);
  });

  it("refuses a `requires` after another statement in an operation body (no fix)", async () => {
    const src = ORDER(`        operation close() {
          open := false
          requires currentUser.isSystem
        }`);
    expect(await codes(src)).toEqual(["loom.requires-in-body"]);
  });

  it("accepts the header form on an operation, a create and a destroy", async () => {
    const src = ORDER(`        create(owner: string) requires currentUser.isSystem { }
        operation close() requires currentUser.isSystem requires owner != "" { open := false }
        destroy requires currentUser.isSystem { }`);
    expect(await codes(src)).toEqual([]);
  });

  it("handlers: before a binding is an error, after one is legal", async () => {
    const src = system(`      aggregate Item { qty: int }
      command Bump { itemId: Item id }
      commandHandler B(cmd: Bump) {
        requires currentUser.isSystem
        let i = Item.get(cmd.itemId)
        requires i.qty < 10
        i.qty := i.qty + 1
      }`);
    expect(await codes(src)).toEqual(["loom.requires-in-body"]);
    const out = await fixed(src);
    expect(out).toContain("commandHandler B(cmd: Bump) requires currentUser.isSystem {");
    expect(await codes(out)).toEqual([]);
  });

  it("an extern handler's gate body becomes `extern requires …;`", async () => {
    const src = system(`      query Q { sku: string }
      queryHandler GetQuote(q: Q): string extern { requires q.sku != "X" }`);
    expect(await codes(src)).toEqual(["loom.requires-in-body"]);
    const out = await fixed(src);
    expect(out).toContain(`queryHandler GetQuote(q: Q): string extern requires q.sku != "X";`);
    expect(await codes(out)).toEqual([]);
  });

  it("types a handler's header gate", async () => {
    const src = system(`      query Q { sku: string }
      queryHandler GetQuote(q: Q): string extern requires q.sku;`);
    expect(await codes(src)).toEqual(["loom.requires-not-bool"]);
  });
});
