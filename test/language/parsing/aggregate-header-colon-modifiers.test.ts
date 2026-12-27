// Gate for D-HEADER-MODIFIER-PLACEMENT (docs/decisions).
// The aggregate-header enum-axis modifiers are COLON clauses
// (`persistedAs: eventLog`); there is no paren form.

import { NodeFileSystem } from "langium/node";
import { beforeAll, describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Aggregate, Model } from "../../../src/language/generated/ast.js";
import { parseHelper } from "../../_helpers/versioned.js";

describe("aggregate-header colon modifiers (M-T5.17 Phase 2)", () => {
  let parse: ReturnType<typeof parseHelper>;
  beforeAll(() => {
    parse = parseHelper(createDddServices(NodeFileSystem).Ddd);
  });

  const parseAgg = async (src: string) => {
    const doc = await parse(src);
    const ctx = (doc.parseResult.value as Model).members.find((m) => m.$type === "BoundedContext");
    // biome-ignore lint/suspicious/noExplicitAny: test navigation
    const agg = (ctx as any)?.members?.find((m: { $type: string }) => m.$type === "Aggregate") as
      | Aggregate
      | undefined;
    return { errs: doc.parseResult.parserErrors.map((e) => e.message).join("; "), agg };
  };

  it("colon form sets the fields", async () => {
    const { errs, agg } = await parseAgg(`context C {
      aggregate Ledger persistedAs: eventLog {
        name: string
      }
    }`);
    expect(errs, `must parse:\n${errs}`).toBe("");
    expect(agg?.persistedAs).toBe("eventLog");
  });

  // The storage layout is not a header clause: it is a per-aggregate map on the
  // context's `resource` binding.
  it("shape and inheritanceUsing parse as per-aggregate maps on the binding", async () => {
    const doc = await parse(`system S {
      storage pg { type: postgres }
      resource cState { for: C, kind: state, use: pg,
        shape: { Doc: document, Note: embedded }, inheritanceUsing: { Base: ownTable } }
    }`);
    const errs = doc.parseResult.parserErrors.map((e) => e.message).join("; ");
    expect(errs, `must parse:\n${errs}`).toBe("");
    const system = (doc.parseResult.value as Model).members.find((m) => m.$type === "System");
    // biome-ignore lint/suspicious/noExplicitAny: test navigation
    const resource = (system as any).members.find((m: { $type: string }) => m.$type === "Resource");
    expect(
      resource.shapes.map((e: { aggregate: string; shape: string }) => [e.aggregate, e.shape]),
    ).toEqual([
      ["Doc", "document"],
      ["Note", "embedded"],
    ]);
    expect(
      resource.layouts.map((e: { aggregate: string; layout: string }) => [e.aggregate, e.layout]),
    ).toEqual([["Base", "ownTable"]]);
  });

  it("the legacy paren form is REJECTED (Phase 2 cutover)", async () => {
    const { errs } = await parseAgg(`context C {
      aggregate Old persistedAs(eventLog) {
        name: string
      }
    }`);
    expect(errs, "paren form must no longer parse").not.toBe("");
  });
});
