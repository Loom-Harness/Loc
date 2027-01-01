// `when` reads the row alone.  The method that judges it is not handed the caller, so one
// that reads `currentUser`, itself or through what it uses, is refused
// (`loom.when-reads-caller`); the same condition is a `requires`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseErrorsOf, parseString } from "../_helpers/parse.js";
import { withPlurals } from "../_helpers/plurals.js";

const sys = (members: string): string =>
  withPlurals(`
system S {
  user { id: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context Town {
    aggregate Task is optimisticallyConcurrent { name: string  n: int  ${members} }
  } }
  storage pg { type: postgres }
  resource st { for: Town, kind: state, use: pg }
  deployable d { platform: node contexts: [Town] resources: [st] serves: none port: 4000 auth: required }
}`);

async function refused(members: string): Promise<string[]> {
  const source = sys(members);
  expect(parseErrorsOf(source)).toEqual([]);
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter((d) => d.code === "loom.when-reads-caller")
    .map((d) => d.message);
}

describe("a `when` that reads the caller", () => {
  it.each([
    ["alone", `operation bump() when currentUser.id != "x" { n := n + 1 }`],
    ["beside the row", `operation bump() when n < 5 and currentUser.id != "x" { n := n + 1 }`],
    [
      "where the body reads the caller too",
      `operation bump() when currentUser.id != "x" { name := currentUser.id }`,
    ],
  ])("is refused %s", async (_what, members) => {
    expect(await refused(members)).toEqual([
      expect.stringContaining("'when' on operation 'Task.bump' reads 'currentUser'. "),
    ]);
  });

  it("is refused through a function, and names it", async () => {
    const members = `function mine(): bool = name == currentUser.id
      operation bump() when mine() { n := n + 1 }`;
    expect(await refused(members)).toEqual([
      expect.stringContaining("reads 'currentUser' through 'mine(…)'"),
    ]);
  });

  it("is accepted as a `requires` beside a `when` over the row", async () => {
    const members = `operation bump() requires currentUser.id != "x" when n < 5 { n := n + 1 }`;
    expect(await refused(members)).toEqual([]);
  });
});
