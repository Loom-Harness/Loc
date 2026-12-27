// What an id compares with: another id of the same aggregate, a text literal that is a
// well-formed id, and `null`.  Any other text equals no id, so the comparison is refused
// (docs/language-reference/05-expressions.md).

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const ID = "00000000-0000-4000-8000-0000000000a1";

const model = (condition: string): string => `
language Domain { term Org { plural: Orgs } term Note { plural: Notes } term Person { plural: People } }
system S {
  user { id: string  tenantId: Org id?  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org is optimisticallyConcurrent { name: string }
      aggregate Person is optimisticallyConcurrent { name: string }
      aggregate Note is tenantOwned, optimisticallyConcurrent {
        text: string
        author: Person id
        operation close() requires ${condition} { text := "closed" }
      }
    }
  }
}`;

const errors = async (condition: string): Promise<string[]> =>
  (await parseString(model(condition), { validate: true })).errors;

describe("comparing an id", () => {
  it.each([
    `currentTenant == "${ID}"`,
    `"${ID}" != currentUser.tenantId`,
    `this.tenant == "${ID}"`,
    `author == "${ID}"`,
    "this.tenant == currentUser.tenantId",
    "currentTenant != null",
  ])("%s is accepted", async (condition) => {
    expect(await errors(condition)).toEqual([]);
  });

  it.each([
    ['currentTenant != ""', '""'],
    ['currentUser.tenantId == "acme"', '"acme"'],
    ['"acme" == this.tenant', '"acme"'],
    [`author == "${ID}0"`, `"${ID}0"`],
  ])("%s is refused", async (condition, text) => {
    const [found, ...rest] = await errors(condition);
    expect(rest).toEqual([]);
    expect(found).toContain(`cannot be compared with the text ${text}, which is not an id`);
  });

  it.each([
    ["currentTenant == currentUser.role", "'Org id' with 'string'"],
    ["author == currentTenant", "'Person id' with 'Org id'"],
  ])("%s is refused", async (condition, types) => {
    expect(await errors(condition)).toEqual([expect.stringContaining(types)]);
  });
});
