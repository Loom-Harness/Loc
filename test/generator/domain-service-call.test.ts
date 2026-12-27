// ExprTarget call-arm coverage for `callKind: "domain-service"`
// (domain-services.md).  One fixed Call node, rendered through all five
// backend leaf tables — the call-syntax each backend emits for a
// `Pricing.quote(cart, customer)` member call into the generated service.

import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../src/generator/_imports/symbol.js";
import { renderCsExpr } from "../../src/generator/dotnet/render-expr.js";
import { renderExpr as renderElixirExpr } from "../../src/generator/elixir/render-expr.js";
import { renderJavaExpr } from "../../src/generator/java/render-expr.js";
import { renderPyExpr } from "../../src/generator/python/render-expr.js";
import { renderModuleExpr } from "../../src/generator/typescript/render-expr.js";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { pyDerivedImports } from "../_helpers/py-imports.js";

const CALL: ExprIR = {
  kind: "call",
  callKind: "domain-service",
  name: "quote",
  args: [
    { kind: "ref", name: "cart", refKind: "param" },
    { kind: "ref", name: "customer", refKind: "param" },
  ],
  serviceRef: { service: "Pricing", op: "quote" },
};

describe("domain-service call rendering — every backend leaf", () => {
  it("TS: Pricing.quote(cart, customer)", () => {
    expect(spellMarkers(renderModuleExpr(CALL))).toBe("Pricing.quote(cart, customer)");
  });

  it(".NET: Pricing.Quote(cart, customer)", () => {
    expect(renderCsExpr(CALL)).toBe("Pricing.Quote(cart, customer)");
  });

  it("Java: Pricing.quote(cart, customer)", () => {
    expect(renderJavaExpr(CALL)).toBe("Pricing.quote(cart, customer)");
  });

  it("Python: bare module function quote(cart, customer)", () => {
    // Spelled bare; the marker also derives `from <context domain module>
    // import quote` into the calling module, the layout naming the module.
    expect(spellMarkers(renderPyExpr(CALL))).toBe("quote(cart, customer)");
    expect(pyDerivedImports(renderPyExpr(CALL))).toEqual(["__loom__.dsvc.Pricing.quote"]);
  });

  it("Elixir: fully-qualified MyApp.Domain.Services.Pricing.quote(...)", () => {
    expect(renderElixirExpr(CALL)).toBe("MyApp.Domain.Services.Pricing.quote(cart, customer)");
  });
});
