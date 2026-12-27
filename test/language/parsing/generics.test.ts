// Gate for D-ENVELOPE-RATIFY, D1-D4-D14-D15 (docs/decisions).
// Carrier-bounded generic payloads (payload-transport-layer.md, P3a).
// Grammar surface — ML-postfix instantiation with the blessed keyword
// constructor `paged` — plus the soft-keyword admission that keeps fields
// named `paged` / `envelope` parsing and the AST-level carrier-bound validator.

import { describe, expect, it } from "vitest";
import type { LspDiagnostic as Diagnostic } from "../../_helpers/diagnostics.js";
import { parseRawOk, parseString } from "../../_helpers/parse.js";

const errorCodes = (diags: Diagnostic[]): (string | number | undefined)[] =>
  diags.filter((d) => d.severity === 1).map((d) => d.code);

describe("generics — grammar (P3a)", () => {
  it("parses a single postfix carrier on a primitive (`string paged`)", () => {
    expect(parseRawOk(`context C { valueObject V { items: string paged } }`)).toBe(true);
  });

  it("parses a postfix carrier on an `X id` base (`Customer id paged`)", () => {
    expect(
      parseRawOk(`context C {
        aggregate Customer { name: string }
        valueObject V { refs: Customer id paged }
      }`),
    ).toBe(true);
  });

  it("parses array-outside-carrier (`string paged[]`)", () => {
    expect(parseRawOk(`context C { valueObject V { pages: string paged[] } }`)).toBe(true);
  });

  it("parses chained constructors (`string paged paged`)", () => {
    // Grammar admits nesting (forward-compatible); the carrier-bound
    // validator restricts it in v1 — see the validator suite below.
    expect(parseRawOk(`context C { valueObject V { x: string paged paged } }`)).toBe(true);
  });
});

describe("generics — soft-keyword admission (P3a)", () => {
  it("still allows a field named `paged`", () => {
    expect(parseRawOk(`context C { valueObject V { paged: int } }`)).toBe(true);
  });

  it("still allows a field named `envelope`", () => {
    expect(parseRawOk(`context C { valueObject V { envelope: string } }`)).toBe(true);
  });

  it("allows a `paged`-named field after an optional/array-suffixed field", () => {
    // The postfix ctor loop sits *before* the `?` / `[]` suffix, so an
    // optional-suffixed field cleanly terminates and the next `paged` token
    // is read as a new member name.
    expect(parseRawOk(`context C { valueObject V { a: int? paged: string } }`)).toBe(true);
    expect(parseRawOk(`context C { valueObject V { a: int[] envelope: string } }`)).toBe(true);
  });

  it("allows a `paged`-named field directly after a bare-type field", () => {
    // This position used to be the accepted, narrow cost of keyword-postfix
    // instantiation: `a: int paged: …` greedily read `paged` as a carrier on
    // `int` (`paged(int)`) and then choked on the `:`, so the carrier words
    // were only usable as field names when the PRECEDING field carried a `?` /
    // `[]` suffix.  Pairwise finding F4 showed the same swallow on the
    // `FieldAccess` modifiers (`secret`), i.e. a
    // class rather than a one-off, and it is closed in the lexer:
    // `src/language/soft-keyword-colon-guard.ts` — a guarded soft keyword
    // immediately followed by `:` is an `ID`, never a keyword.  The cost is
    // therefore no longer paid, and no suffix/reordering workaround is needed.
    expect(parseRawOk(`context C { valueObject V { a: int paged: string } }`)).toBe(true);
  });
});

describe("generics — carrier-bound validator (P3a)", () => {
  it("rejects nested carriers (`string paged paged`) with loom.generic-arg-not-carrier", async () => {
    const { diagnostics } = await parseString(`context C { response R { x: string paged paged } }`);
    expect(errorCodes(diagnostics)).toContain("loom.generic-arg-not-carrier");
  });

  it("accepts a single carrier in a transport position (payload field)", async () => {
    const { diagnostics } = await parseString(`context C { response R { items: string paged } }`);
    expect(errorCodes(diagnostics)).not.toContain("loom.generic-arg-not-carrier");
    expect(errorCodes(diagnostics)).not.toContain("loom.generic-position");
  });
});

describe("generics — position restriction (P3b)", () => {
  it("allows a carrier as a payload field", async () => {
    const { diagnostics } = await parseString(`context C { response R { items: string paged } }`);
    expect(errorCodes(diagnostics)).not.toContain("loom.generic-position");
  });

  it("allows a carrier as a queryHandler return (paged read exposed through the read-only port)", async () => {
    const { diagnostics } = await parseString(`context C {
      aggregate Order { region: string }
      criterion InRegion(rgn: string) of Order = region == rgn
      query ListInRegion { rgn: string }
      queryHandler ListInRegion(q: ListInRegion): Order paged {
        let r = Order.all(InRegion(q.rgn))
        return r
      }
    }`);
    expect(errorCodes(diagnostics)).not.toContain("loom.generic-position");
  });

  it("rejects a carrier as a stored aggregate/value-object field (loom.generic-position)", async () => {
    const { diagnostics } = await parseString(
      `context C { valueObject V { items: string paged } }`,
    );
    expect(errorCodes(diagnostics)).toContain("loom.generic-position");
  });
});
