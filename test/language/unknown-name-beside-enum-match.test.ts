// `loom.unknown-name` stays silent in a document whose references did not all
// resolve, since a name could then be one it cannot see.  A `match` arm over an
// enum value links to no type and is no such reference: with one in the file, a
// name that stands for nothing is still reported, not handed to the lowerer.

import { describe, expect, it } from "vitest";
import { diagText } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";

const unknown = async (arms: string, body: string): Promise<string[]> => {
  const { diagnostics } = await parseString(`
system S {
  roles { till }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  user Till { role: till }
  subdomain D {
    context C has handlers {
      enum Wear { Fresh, Used }
      aggregate Hold is optimisticallyConcurrent has crud { state: string }
      domainService Rates { operation rate(w: Wear): int { return match w { ${arms} } } }
      workflow Reserve { create(s: string): Hold id requires true { ${body} } }
    }
  }
}`);
  return diagnostics.filter((d) => d.code === "loom.unknown-name").map(diagText);
};

const ARMS = "Fresh => 1, Used => 2";

describe("loom.unknown-name beside a match over an enum", () => {
  it.each([
    [
      "a binding out of its `with` block",
      `with currentUser = Till { let r = send CreateHold { state: s } }  return r`,
      "r",
    ],
    ["a name nothing declares", `let h = send CreateHold { state: nope }  return h`, "nope"],
  ])("reports %s", async (_n, body, name) => {
    const found = await unknown(ARMS, body);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`'${name}'`);
  });

  it("stays silent where a name could be one it cannot see", async () => {
    expect(
      await unknown(ARMS, `let m: Missing = nope  let h = send CreateHold { state: s }  return h`),
    ).toEqual([]);
  });
});
