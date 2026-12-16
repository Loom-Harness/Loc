// A nullable `money?` / `decimal?` in a comparison (follow-up to banking eval
// B-13, #3139).  Money is an OBJECT on node (decimal.js `Decimal`), java
// (`BigDecimal`) and elixir (`%Decimal{}`), so each backend dispatches money
// comparisons through a method — and that method had no null story:
//
//   * node   — `subtotal == fee` rendered `subtotal.eq(fee)`: decimal.js throws
//              `[DecimalError] Invalid argument: null` (and tsc TS2345); a
//              nullable LEFT fell to reference `===` and native `>` (which
//              compares `valueOf()` STRINGS on a Decimal).
//   * java   — `fee == null` rendered `fee.compareTo(null) == 0`: an NPE on
//              every call, present or absent.
//   * elixir — `subtotal == fee` rendered `Decimal.compare(subtotal, nil)`,
//              which raises; a nullable LEFT fell to struct `==` (10 ≠ 10.00)
//              and Erlang term ordering for `>`.
//
// .NET (`decimal?` lifted operators) and python (`Decimal == None` is False)
// were already right and are pinned unchanged.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = (platform: string) => `
system R {
  subdomain S { context C {
    aggregate Inv with crudish {
      subtotal: money
      fee: money?
      rate: decimal?
      function hasFee(): bool = fee != null
      function noFee(): bool = fee == null
      function hasSubtotal(): bool = subtotal != null
      function feeIsSubtotal(): bool = fee == subtotal
      function subtotalIsFee(): bool = subtotal == fee
      function feeIs(x: money?): bool = fee == x
      function rateIs(r: decimal): bool = r == rate
      function feeAbove(): bool = fee > money("0")
      operation charge() {
        precondition fee == null || fee > money("0")
        subtotal := subtotal + money("1")
      }
    }
    repository Invs for Inv { }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: ${platformSource(platform)}, contexts: [C], dataSources: [st], port: 3000, serves: none }
}
`;

async function file(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(SOURCE(platform));
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  if (!hit) throw new Error(`no generated file ending in ${suffix}`);
  return hit[1];
}

describe("node — a `money?` comparison is null-safe", () => {
  it("`x == null` / `x != null` are plain null checks, never `x.eq(null)`", async () => {
    const inv = await file("node", "/inv.ts");
    expect(inv).toContain("public hasFee(): boolean { return this._fee !== null; }");
    expect(inv).toContain("public noFee(): boolean { return this._fee === null; }");
    // A plain `money` vs the `null` literal — the shape that rendered
    // `this._subtotal.eq(null)` (the left stamp is the bare `money`).
    expect(inv).toContain("public hasSubtotal(): boolean { return this._subtotal !== null; }");
    expect(inv).not.toMatch(/\.eq\(null\)/);
  });

  it("a nullable side compares canonical text on either side, not `.eq` / `===`", async () => {
    const inv = await file("node", "/inv.ts");
    expect(inv).toContain("return (this._fee)?.toString() === (this._subtotal).toString();");
    expect(inv).toContain("return (this._subtotal).toString() === (this._fee)?.toString();");
    expect(inv).toContain("return (this._fee)?.toString() === (x)?.toString();");
    expect(inv).not.toContain(".eq(this._fee)");
  });

  it("an ordering on a `money?` dispatches through the Decimal method, false when absent", async () => {
    const inv = await file("node", "/inv.ts");
    // An unguarded ordering against an absent side answers false (`?.` → `?? false`).
    expect(inv).toContain('return ((this._fee)?.gt(new Decimal("0")) ?? false);');
    // Behind `fee == null ||` the operand is narrowed to `money`: a plain call.
    expect(inv).toContain('this._fee === null || this._fee.gt(new Decimal("0"))');
  });

  it("`decimal?` (a JS number) keeps native strict equality", async () => {
    const inv = await file("node", "/inv.ts");
    expect(inv).toContain("return r === this._rate;");
  });
});
