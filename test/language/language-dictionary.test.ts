// The `language` dictionary: a declared plural names the aggregate's routes;
// unknown term keys are refused.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { plural, setDeclaredPlurals } from "../../src/util/naming.js";

const model = (term: string) => `language Sales {
  ${term}
}
system S {
  subdomain M {
    context C {
      aggregate Person has crud { name: string }
    }
  }
}
`;

describe("language dictionary", () => {
  it("parses a term with a plural and a description", async () => {
    const r = await validate(model('term Person { plural: People  description: "A buyer." }'));
    expect(r.diagnostics.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
  });

  it("refuses an unknown term property and a duplicate term", async () => {
    const r = await validate(
      model("term Person { avoid: Human }\n  term Person { plural: People }"),
    );
    const codes = r.diagnostics.map((d) => d.code);
    expect(codes).toContain("loom.language-term-property-unknown");
    expect(codes).toContain("loom.language-term-duplicate");
  });

  it("plural() answers the declared plural in the input's casing", () => {
    setDeclaredPlurals(new Map([["OrderLine", "OrderLinez"]]));
    try {
      expect(plural("OrderLine")).toBe("OrderLinez");
      expect(plural("orderLine")).toBe("orderLinez");
      expect(plural("order_line")).toBe("order_linez");
      expect(plural("Box")).toBe("Boxes");
    } finally {
      setDeclaredPlurals(new Map());
    }
  });
});
