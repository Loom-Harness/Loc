// `extends <Base>` names the base of the aggregate's own context: two contexts
// may each declare a `Contact`.

import { describe, expect, it } from "vitest";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (first: string, second: string) => `
context One { ${first} }
context Two { ${second} }
language Domain { term Person { plural: Persons } term Company { plural: Companies } }`;
const PERSON =
  "abstract aggregate Contact { email: string }  aggregate Person extends Contact has crud { note: string }";
const COMPANY =
  "abstract aggregate Contact { phone: string }  aggregate Company extends Contact has crud { note: string }";

const fieldsOf = async (source: string, name: string) =>
  allContexts(await buildLoomModel(source))
    .flatMap((c) => c.aggregates)
    .find((a) => a.name === name)
    ?.fields.map((f) => f.name);

describe("`extends` over two contexts with a base of one name", () => {
  it.each([
    ["the first", model(PERSON, COMPANY)],
    ["the second", model(COMPANY, PERSON)],
  ])("links to the own context's base when Person is %s", async (_, source) => {
    expect(await fieldsOf(source, "Person")).toEqual(expect.arrayContaining(["email", "note"]));
    expect(await fieldsOf(source, "Company")).toEqual(expect.arrayContaining(["phone", "note"]));
    expect(await fieldsOf(source, "Company")).not.toContain("email");
  });
});
