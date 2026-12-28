// A `with` block is refused on a frozen backend wherever a body can hold one:
// its emitters have no arm for the block, so a body the refusal misses stops
// generation with an internal error.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (body: string, platform: string) => `
system S {
  user { id: string  tenantId: string }
  subdomain Ops {
    tenancy using Org
    context Board has handlers {
      aggregate Org { name: string }
      aggregate Note is tenantOwned { text: string }
      event Posted is tenantOwned { org: Org id }
      ${body}
    }
  }
  api A has routes(of: Ops)
  storage pg { type: postgres }
  resource st { for: Board, kind: state, use: pg }
  deployable api { platform: ${platform}, contexts: [Board], dataSources: [st], serves: A,${platform === "elixir" ? " design: coreComponents," : ""} port: 3000 }
}`;

const BODIES: [string, string, string][] = [
  [
    "queryHandler",
    "queryHandler 'PeekAt'",
    `query Peek { org: Org id }
      queryHandler PeekAt(q: Peek): int {
        let n = 0
        with currentTenant = q.org { let xs = Note.all() }
        return n
      }`,
  ],
  [
    "commandHandler",
    "commandHandler 'PostIn'",
    `command Post { org: Org id }
      commandHandler PostIn(cmd: Post): int {
        with currentTenant = cmd.org { let n = Note.create(text: "a") }
        return 1
      }`,
  ],
  [
    "workflow create",
    "workflow 'Start'",
    `workflow Start { create(org: Org id) {
        with currentTenant = org { let n = Note.create(text: "a") } } }`,
  ],
];

const refusals = async (body: string, platform: string) =>
  validateLoomModel(await buildLoomModel(model(body, platform))).filter(
    (d) => d.code === "loom.target-frozen-unsupported" && d.message.includes("`with` blocks"),
  );

describe.each(BODIES)("a `with` block in a %s", (_kind, what, body) => {
  it.each(["dotnet", "java", "python", "elixir"])("is refused on %s", async (platform) => {
    const found = await refusals(body, platform);
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toContain(what);
  });

  it("renders on node", async () => {
    expect(await refusals(body, "node")).toEqual([]);
  });
});
