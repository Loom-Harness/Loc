// Gate for D-WIRE-POLICY (docs/decisions).
// The python/FastAPI backend takes every wire refusal from ONE IR fact — the
// `wirePolicy` table (`src/ir/util/wire-policy.ts`): status, title, fixed
// detail or sentence, field message, ingress JSON type.  Twin of the node
// census (`test/generator/hono/wire-policy-census.test.ts`).
//
// Ingress consistency: the request annotation for each wire primitive
// carries the guard that accepts exactly the JSON type `ingressFor` names,
// with no coercion.
//
// That no emitter picks a refusal itself is held by the frozen-emitter lock
// (`test/system/frozen-emitter-census.test.ts`).

import { describe, expect, it } from "vitest";
import { requestPyType } from "../../../src/generator/python/emit/http-models.js";
import type { BoundedContextIR } from "../../../src/ir/types/loom-ir.js";
import type { WirePrimitive } from "../../../src/ir/types/wire-types.js";
import { ingressFor } from "../../../src/ir/util/wire-policy.js";

describe("python wire-policy census — ingress", () => {
  const ctx = {} as BoundedContextIR;
  const annotation = (p: WirePrimitive): string =>
    requestPyType({ kind: "primitive", name: p } as never, ctx);

  // The request annotation per JSON type: a guard alias that refuses every
  // other JSON type (pydantic's lax mode would coerce `"5"` and `1`).
  const GUARD: Record<string, RegExp> = {
    number: /Wire(Num|Int)|Int32/,
    boolean: /StrictBool/,
  };

  it.each(
    (["int", "long", "decimal", "bool"] as const).filter((p) => ingressFor(p).json in GUARD),
  )("a %s body field is guarded to exactly the fact's JSON type", (p) => {
    expect(annotation(p)).toMatch(GUARD[ingressFor(p).json]!);
  });

  it("a money body field is the string-only alias", () => {
    expect(ingressFor("money").json).toBe("string");
    expect(annotation("money")).toContain("MoneyStr");
  });

  it("a required string accepts the empty string", () => {
    expect(ingressFor("string").emptyStringValid).toBe(true);
    expect(annotation("string")).not.toMatch(/min_length|StringConstraints/);
  });
});
