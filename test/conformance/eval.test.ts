// The evaluator's rule over other rows: `exists`, as a share rule writes it.
// Only the attack sweep hands it rows; a probe, which has none, gets no verdict.

import { describe, expect, it } from "vitest";
import { type EvalEnv, holds } from "../../src/conformance/eval.js";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { loadFixture } from "./_load.js";

describe("a share rule", async () => {
  const { sys } = await loadFixture("shareable");
  const ctx = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.policyRowRules.length > 0)!;
  const ruleOf = (access: "read" | "write"): ExprIR =>
    ctx.policyRowRules.find((r) => r.aggregate === "Category" && r.access === access)!.where;
  const share = { category: "c1", tenantId: "A", user: "ann", revoked: false, write: false };
  const env = (rows: readonly object[] | undefined, user = "ann"): EvalEnv => ({
    user: { id: user, operatingTenant: "A" },
    row: { id: "c1", tenantId: "A" },
    rowsOf: () => rows as readonly Record<string, unknown>[] | undefined,
  });

  it("opens the row its record names to the person it names", () => {
    expect(holds(ruleOf("read"), env([share]))).toBe(true);
    expect(holds(ruleOf("read"), env([share], "bob"))).toBe(false);
    expect(holds(ruleOf("read"), env([{ ...share, category: "c2" }]))).toBe(false);
    expect(holds(ruleOf("read"), env([]))).toBe(false);
  });

  it("asks the record's flags", () => {
    expect(holds(ruleOf("read"), env([{ ...share, revoked: true }]))).toBe(false);
    expect(holds(ruleOf("write"), env([share]))).toBe(false);
    expect(holds(ruleOf("write"), env([{ ...share, write: true }]))).toBe(true);
  });

  it("gives no verdict without the rows, or on a row that lacks a field", () => {
    expect(holds(ruleOf("read"), env(undefined))).toBe("undecidable");
    expect(holds(ruleOf("read"), { ...env([]), rowsOf: undefined })).toBe("undecidable");
    const { tenantId: _, ...untold } = share;
    expect(holds(ruleOf("read"), env([untold]))).toBe("undecidable");
    // One record that does open the row decides it whatever the others lack.
    expect(holds(ruleOf("read"), env([untold, share]))).toBe(true);
  });
});
