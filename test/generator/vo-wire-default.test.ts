// A VALUE-OBJECT field default at the WIRE boundary.
//
// A field default is rendered by each backend's DOMAIN expression renderer.
// On the backends with a distinct wire DTO that puts a domain class into a
// wire-typed slot — which python (`mypy --strict`) and .NET (CS0246) reject
// and Hono ACCEPTS, structurally.  That asymmetry is why the assertions below
// are per-backend text rather than one shared shape: there is no single
// "correct" rendering, because the three targets disagree about what a wire
// default can even BE.
//
//   python  a Pydantic default is an ordinary runtime expression → it can be
//           the wire model itself: `CostModel(amount=0, currency="USD")`.
//   .NET    a record parameter default must be a COMPILE-TIME CONSTANT
//           (CS1736), and no constructor call is one → the param goes nullable
//           and the controller coalesces, reusing the escape hatch
//           server-sourced defaults already take.
//   hono    `.default(...)` feeds a zod schema whose output is the wire object
//           → a plain object literal, not the domain class.
//
// The compile tiers own whether the emitted projects BUILD (that is
// `corpus:vo-field-default`); this file owns the SHAPE, so a regression is a
// fast unit failure rather than a five-minute docker build.

import { describe, expect, it } from "vitest";
import { generateCorpusCasePyRoles as generateCorpusCase } from "../fixtures/corpus/harness.js";

const FEATURE = "vo-field-default";

function fileEndingWith(files: Map<string, string>, suffix: string): string {
  const hit = [...files].find(([p]) => p.endsWith(suffix));
  expect(hit, `no emitted file ends with ${suffix} — the probe is stale`).toBeDefined();
  return hit![1];
}

describe("a value-object field default renders in the WIRE shape", () => {
  it("hono: the zod default is a wire object literal, not a domain instance", async () => {
    const src = fileEndingWith(await generateCorpusCase(FEATURE, "node"), "invoice.schemas.ts");
    expect(src).toContain('total: CostSchema.default({ amount: 0, currency: "USD" })');
    // This is the one that COMPILES either way — structural typing — so
    // nothing but this assertion stands between it and silent reintroduction.
    expect(src).not.toContain("CostSchema.default(new Cost(");
  });
});
