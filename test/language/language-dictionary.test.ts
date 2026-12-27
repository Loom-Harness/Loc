// The `language` dictionary: a declared plural names the aggregate's routes;
// unknown term keys are refused.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { plural, setDeclaredPlurals } from "../../src/util/naming.js";
import { parseString } from "../_helpers/parse.js";
import { validate } from "../_helpers/versioned.js";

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
      expect(plural("Box")).toBe("Box");
    } finally {
      setDeclaredPlurals(new Map());
    }
  });
});

describe("language dictionary and macros", () => {
  it("names macro-written handlers with the declared plural", async () => {
    const { model: ast } = await parseString(
      `${model("term Person { plural: People }").replace("context C {", "context C has handlers {")}`,
    );
    const names = [...AstUtils.streamAst(ast)]
      .map((n) => (n as { name?: unknown }).name)
      .filter((n): n is string => typeof n === "string");
    expect(names.filter((n) => n.includes("People")).length).toBeGreaterThan(0);
    expect(names.filter((n) => n.includes("Persons"))).toEqual([]);
  });
});
