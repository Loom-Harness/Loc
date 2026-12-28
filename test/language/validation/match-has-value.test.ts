// A `match` used for its value has one in every case (`loom.match-no-else`,
// `loom.match-non-exhaustive`); arms that build page elements may show nothing.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString } from "../../_helpers/parse.js";

const CODES = ["loom.match-no-else", "loom.match-non-exhaustive"];

/** The two rules' findings: the predicate form's from the source, the union
 *  form's from the resolved model. */
async function found(src: string) {
  const { model, diagnostics } = await parseString(src);
  const syntax = diagnostics.filter((d) => d.code === undefined && d.severity === 1);
  expect(syntax.map((d) => d.message)).toEqual([]);
  return [
    ...diagnostics.map((d) => ({
      code: String(d.code),
      severity: d.severity === 1 ? "error" : "warning",
      message: d.message,
    })),
    ...validateLoomModel(enrichLoomModel(lowerModel(model))),
  ].filter((d) => CODES.includes(d.code ?? ""));
}

const inAggregate = (member: string) =>
  `system S { subdomain D { context C { aggregate A { n: int  ${member} } } } }`;
const inPage = (rest: string) =>
  `system S { ui W { framework: react  page P { route: "/"  state { n: int = 0 } ${rest} } } }`;

describe("a predicate match with no else", () => {
  const refused: Record<string, string> = {
    "in a derived field": inAggregate("derived d: int = match { n > 0 => 1 }"),
    "whose result may be absent": inAggregate("derived d: int? = match { n > 0 => 1 }"),
    "whose conditions cover every case": inAggregate(
      "derived d: int = match { n > 0 => 1, n <= 0 => 2 }",
    ),
    "in a function": inAggregate("function f(): int = match { n > 0 => 1 }"),
    "in the arm of another": inAggregate(
      "derived d: int = match { n > 0 => match { n > 9 => 1 }, else => 2 }",
    ),
    "in a page's derived value": inPage(
      'derived s: string = match { n > 0 => "a" }  body: Text { s }',
    ),
    "in the text of a page element": inPage('body: Text { match { n > 0 => "a" } }'),
  };
  for (const [where, src] of Object.entries(refused)) {
    it(`is refused ${where}`, async () => {
      const [d, ...more] = await found(src);
      expect(more).toEqual([]);
      expect(d).toMatchObject({ code: "loom.match-no-else", severity: "error" });
      expect(d!.message).toContain("'else => null'");
    });
  }

  const legal: Record<string, string> = {
    "with `else => null`": inAggregate("derived d: int? = match { n > 0 => 1, else => null }"),
    "around a page element": inPage('body: Stack { match { n > 0 => Text { "a" } } }'),
    "around the author's component": inPage("body: Stack { match { n > 0 => Hint() } }").replace(
      "page P",
      'component Hint() { body: Text { "h" } }  page P',
    ),
    "around a nested match of page elements": inPage(
      'body: Stack { match { n > 0 => match { n > 9 => Text { "a" } } } }',
    ),
  };
  for (const [what, src] of Object.entries(legal)) {
    it(`is accepted ${what}`, async () => {
      expect(await found(src)).toEqual([]);
    });
  }
});

describe("a union match that misses a variant", () => {
  const union = (body: string) => `system S { subdomain D { context C {
    error Gone { why: string }
    aggregate A { n: int }
    domainService Look { operation at(n: int): int or Gone { return n } }
    workflow W { create(n: int) { let r = Look.at(n)  ${body} } }
  } } }`;

  it("is an error where its value is used", async () => {
    const [d] = await found(union("let k = match r { int v => v }"));
    expect(d).toMatchObject({ code: "loom.match-non-exhaustive", severity: "error" });
    expect(d!.message).toContain("no value for 'Gone'");
  });

  it("needs no else when every variant has an arm", async () => {
    expect(await found(union("let k = match r { int v => v, Gone g => 0 }"))).toEqual([]);
  });

  it("stays a warning on the statement form", async () => {
    const [d] = await found(union("match r { int v => { } }"));
    expect(d).toMatchObject({ code: "loom.match-non-exhaustive", severity: "warning" });
    expect(d!.message).toContain("does nothing for 'Gone'");
  });
});
