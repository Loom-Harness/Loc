// The java/Spring backend takes every wire refusal from ONE IR fact — the
// `wirePolicy` table (`src/ir/util/wire-policy.ts`): status, title, fixed
// detail or sentence, field message, ingress JSON type.  Twin of the node and
// python censuses (`test/generator/hono/wire-policy-census.test.ts`).
//
// Ingress consistency: the emitted Jackson coercion config refuses every
// JSON type `ingressFor` does not accept, for each wire primitive.
//
// That no emitter picks a refusal itself is held by the frozen-emitter lock
// (`test/system/frozen-emitter-census.test.ts`).

import { describe, expect, it } from "vitest";
import { renderWireNumberStrictness } from "../../../src/generator/java/emit/common.js";
import { javaIngressCoercions } from "../../../src/generator/java/wire-policy-java.js";
import { ingressFor } from "../../../src/ir/util/wire-policy.js";

describe("java wire-policy census — ingress", () => {
  const src = renderWireNumberStrictness("com.example");
  const group = (logical: string): string => {
    const at = src.indexOf(`LogicalType.${logical},`);
    expect(at, `no coercion group for LogicalType.${logical}`).toBeGreaterThan(-1);
    return src.slice(at, src.indexOf("});", at) + 3);
  };

  it.each([
    ["int", "Integer"],
    ["long", "Integer"],
    ["decimal", "Float"],
    ["money", "Textual"],
    ["string", "Textual"],
    ["bool", "Boolean"],
  ] as const)("a %s body field's coercion group refuses every JSON type the fact does not accept", (p, logical) => {
    const rejected = javaIngressCoercions().find((c) => c.logical === logical)!.reject;
    const body = group(logical);
    for (const shape of rejected) {
      expect(body).toContain(`CoercionInputShape.${shape}, CoercionAction.Fail`);
    }
    // The accepted JSON type is never failed.
    const accepted = ingressFor(p).json;
    if (accepted === "string") expect(rejected).not.toContain("String");
    if (accepted === "boolean") expect(rejected).not.toContain("Boolean");
    if (accepted === "number") expect(rejected).not.toEqual(expect.arrayContaining(["Integer"]));
  });
});
