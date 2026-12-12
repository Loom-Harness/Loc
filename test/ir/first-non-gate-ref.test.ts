// `firstNonGateRef` finds a disallowed reference anywhere in a gate expression.
// It rides `walkExprDeep`, so a reference wrapped in a kind the gate checks do
// not list by hand (here an `i18nFormat` hole) is found like any other.  The
// one-level hand-written switch it replaced returned null for such a kind.

import { describe, expect, it } from "vitest";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { firstNonGateRef, GATE_ALLOWED_REFS } from "../../src/ir/validate/checks/query-checks.js";

const param: ExprIR = { kind: "ref", name: "secret", refKind: "param" };
const user: ExprIR = { kind: "ref", name: "currentUser", refKind: "current-user" };

describe("firstNonGateRef", () => {
  it("returns null when every reference is one a gate may read", () => {
    expect(firstNonGateRef(user, GATE_ALLOWED_REFS)).toBeNull();
  });

  it("finds a disallowed reference under a wrapper kind", () => {
    const wrapped: ExprIR = { kind: "i18nFormat", inner: param, format: ", number" };
    expect(firstNonGateRef(wrapped, GATE_ALLOWED_REFS)).toBe("secret");
  });
});
