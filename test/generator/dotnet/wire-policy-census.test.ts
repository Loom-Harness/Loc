// The .NET backend (EF and Dapper alike) takes every wire refusal from ONE IR
// fact — the `wirePolicy` table (`src/ir/util/wire-policy.ts`): status, title,
// fixed detail or sentence, field message, ingress JSON type.  Twin of the node
// census (`test/generator/hono/wire-policy-census.test.ts`).
//
// Ingress consistency: the emitted request converters accept exactly the
// JSON type `ingressFor` names, with no coercion.
//
// That no emitter picks a refusal itself is held by the frozen-emitter lock
// (`test/system/frozen-emitter-census.test.ts`).

import { describe, expect, it } from "vitest";
import { renderValidationProblem } from "../../../src/generator/dotnet/emit/api.js";
import { ingressFor, wireStatus } from "../../../src/ir/util/wire-policy.js";

describe("dotnet wire-policy census — ingress", () => {
  const src = renderValidationProblem("App");

  it("the fact's ingress is one JSON type per primitive", () => {
    expect(ingressFor("int").json).toBe("number");
    expect(ingressFor("money").json).toBe("string");
    expect(ingressFor("string").emptyStringValid).toBe(true);
  });

  it("a wrong-typed value is the field-invalid refusal at its pointer, not a malformed body", () => {
    const at = src.indexOf("IsTypeMismatch(ModelError");
    const malformed = src.indexOf("var malformed =");
    expect(at).toBeGreaterThan(-1);
    expect(at, "the type-mismatch arm must run before the malformed-body arm").toBeLessThan(
      malformed,
    );
    const arm = src.slice(at, malformed);
    expect(arm).toContain(`Status = ${wireStatus("field-invalid")}`);
    expect(arm).toContain("could not be converted");
  });

  it('an absent required field reads "<field> is required"', () => {
    expect(src).toContain('MissingSuffix = " is required"');
  });
});
