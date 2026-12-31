// A frontend knows the types of the contexts its backend hosts, each by its bare name.  A type of
// another context, or two of one name, is refused where the ui names it; and of two contexts that
// declare one name, the frontend gets the one its backend hosts.

import { describe, expect, it } from "vitest";
import { buildFrontendContract } from "../../../src/ir/contract/frontend-contract.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { onlyTenancyView } from "../../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { parseString, parseValid } from "../../_helpers/parse.js";

const PLACE = "valueObject Place { row: string  number: int }";
const SHELF = "valueObject Place { shelf: string }";

interface Case {
  /** What contexts `C` (hosted by the ui's backend) and `Two` declare. */
  c?: string;
  two?: string;
  ui: string;
  root?: string;
  /** Host `Two` on the ui's backend as well. */
  together?: boolean;
  /** Declare `Two` before `C`. */
  twoFirst?: boolean;
}

const source = ({ c = "", two = "", ui, root = "", together = false, twoFirst = false }: Case) => {
  const subdomains = [
    `subdomain SC { context C has handlers { ${c} aggregate A1 has crud { x: string } } }`,
    `subdomain ST { context Two has handlers { ${two} aggregate A2 has crud { x: string } } }`,
  ];
  return `
${root}
system P {
  ${(twoFirst ? subdomains.reverse() : subdomains).join("\n  ")}
  api CApi has routes(of: SC)
  api TApi has routes(of: ST)
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  resource st2 { for: Two, kind: state, use: primary }
  ui WebApp { ${ui} }
  ${
    together
      ? "deployable one { platform: node contexts: [C, Two] resources: [st, st2] serves: [CApi, TApi] port: 4000 }"
      : `deployable one { platform: node contexts: [C] resources: [st] serves: CApi port: 4000 }
  deployable two { platform: node contexts: [Two] resources: [st2] serves: TApi port: 4001 }`
  }
  deployable web { platform: web ui: WebApp targets: one design: shadcn port: 3000 }
}
language Domain { term A1 { plural: A1s } term A2 { plural: A2s } }`;
};

const codes = async (c: Case): Promise<(string | undefined)[]> => {
  const { diagnostics } = await parseString(source(c), { validate: true });
  return diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => (d.data as { code?: string } | undefined)?.code ?? (d.code as string | undefined));
};

const page = (state: string, body = 'Text { "a" }') =>
  `page Now { route: "/now" state { ${state} } body: ${body} }`;

describe("a type of a context the ui's backend does not host", () => {
  it.each([
    ["a state", { two: PLACE, ui: page("p: Place", "Text { p.row }") }],
    ["an enum state", { two: "enum Kind { Z }", ui: page("k: Kind") }],
    ["a component parameter", { two: PLACE, ui: "component B(p: Place) { body: Text { p.row } }" }],
    ["an aggregate parameter", { ui: "component B(a: A2) { body: Text { a.x } }" }],
    ["an extern function", { two: PLACE, ui: 'function f(p: Place): string extern from "./f"' }],
    ["a store", { two: PLACE, ui: "store St { state { p: Place? } }" }],
    ["a type both contexts declare", { c: PLACE, two: SHELF, ui: page("p: Two.Place") }],
    [
      "a root-level component, which every frontend holds",
      { two: PLACE, root: "component B(p: Place) { body: Text { p.row } }", ui: "" },
    ],
  ])("is refused in %s", async (_what, c) => {
    expect(await codes(c)).toEqual(["loom.ui-type-not-served"]);
  });

  it("is refused in a builder", async () => {
    const built = page("n: int = 0", 'Text { Two.Place { shelf: "z" }.shelf }');
    expect(await codes({ two: SHELF, ui: built })).toEqual(["loom.ui-type-not-served"]);
  });

  it("is refused in a bare construction only where the backend hosts both", async () => {
    const made = { c: PLACE, two: SHELF, ui: page("n: int = 0", 'Text { Place("a", 1).row }') };
    expect(await codes(made)).toEqual([]);
    expect(await codes({ ...made, together: true })).toEqual(["loom.ambiguous-value-object"]);
  });

  it.each([
    [{ c: PLACE, two: SHELF }, "row", []],
    [{ c: PLACE, two: SHELF, twoFirst: true }, "row", []],
    [{ c: PLACE, two: SHELF, twoFirst: true }, "shelf", ["loom.unknown-member"]],
  ])("a bare construction of %j is the hosted one's: `.%s`", async (declared, member, refused) => {
    const c = { ...declared, ui: page("n: int = 0", `Text { Place("a", 1).${member} }`) };
    expect(await codes(c)).toEqual(refused);
    if (refused.length > 0) return;
    const model = enrichLoomModel(lowerModel(await parseValid(source(c))));
    const errors = validateLoomModel(model).filter((d) => d.severity === "error");
    expect(errors.map((d) => d.code)).toEqual([]);
  });

  it("is accepted once the backend hosts the context", async () => {
    const ui = page('p: Place = Place { row: "a", number: 1 }', "Text { p.row }");
    expect(await codes({ two: PLACE, ui, together: true })).toEqual([]);
  });
});

describe("a name two contexts declare", () => {
  it.each([
    "valueObject Kind { a: string }",
    "enum Kind { X }",
  ])("is refused bare, for `%s`", async (decl) => {
    expect(await codes({ c: decl, two: decl, ui: page("k: Kind?") })).toEqual([
      "loom.ambiguous-ui-type",
    ]);
  });

  it("may be used from both by one ui", async () => {
    const both = "p: C.Place?  q: Two.Place?";
    expect(await codes({ c: PLACE, two: SHELF, ui: page(both), together: true })).not.toContain(
      "loom.foreign-name-clash",
    );
  });

  it.each([
    false,
    true,
  ])("is the declaration of the context the backend hosts (other one first: %s)", async (twoFirst) => {
    const c = `${PLACE} enum Kind { X, Y }`;
    const two = `${SHELF} enum Kind { Z }`;
    const ui = page(
      'p: C.Place = C.Place { row: "a", number: 1 }  k: C.Kind = X',
      "Text { p.row }",
    );
    const model = enrichLoomModel(lowerModel(await parseValid(source({ c, two, ui, twoFirst }))));
    expect(model.loweringViolations).toEqual([]);
    const { wire } = buildFrontendContract(
      model,
      onlyTenancyView(model.systems[0]!, "test"),
      new Set(["C"]),
    );
    const place = wire.valueObjects.find((v) => v.name === "Place");
    expect(place?.context).toBe("C");
    expect(place?.fields.map((f) => f.name)).toEqual(["row", "number"]);
    expect(wire.enums.find((e) => e.name === "Kind")?.values).toEqual(["X", "Y"]);
  });
});
