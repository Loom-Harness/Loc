// `loom.listener-letters-unlisted`: a context whose listeners' deliveries can park, and
// whose letters no route lists.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const GATE = 'policy { read DeadLetter requires currentUser.id == "ann" }';
const DURABLE = "channel Bus { carries: Placed  delivery: queue  retention: work }";
const LOSSY = "channel Bus { carries: Placed  delivery: broadcast  retention: ephemeral }";

interface Model {
  /** Members of `Orders`, which raises the event. */
  orders?: string;
  /** Members of `Billing`, which hears it. */
  billing?: string;
  platform?: string;
  user?: string;
  hosts?: string;
}

const model = ({
  orders = "",
  billing = "",
  platform = "node",
  user = "user { id: string }\n  auth { provider: keycloak  enforcement: opt }",
  hosts = "Orders, Billing",
}: Model) => `system S {
  ${user}
  subdomain Shop {
    context Orders has handlers {
      aggregate Order { create() { }  operation place() { emit Placed { order: id } } }
      published event Placed { order: Order id }
      ${orders}
    }
    context Billing has handlers {
      projection Placings key: order {
        order: Orders.Order id  n: int
        on(e: Orders.Placed) by e.order { n += 1 }
      }
      ${billing}
    }
  }
  storage pg { type: postgres }
  resource o { for: Orders, kind: state, use: pg }
  resource b { for: Billing, kind: state, use: pg }
  deployable d { platform: ${platform} contexts: [${hosts}] resources: [o, b] serves: none port: 4000 }
}`;

async function warned(m: Model): Promise<string[]> {
  const { model: ast, errors } = await parseString(model(m));
  expect(errors).toEqual([]);
  return validateLoomModel(await toLoomModel(ast))
    .filter((d) => d.code === "loom.listener-letters-unlisted")
    .map((d) => `${d.severity} ${d.source}: ${d.message}`);
}

describe("letters that no route lists", () => {
  it("are warned about, naming the context, the event and the missing line", async () => {
    const [hit, ...rest] = await warned({});
    expect(rest).toEqual([]);
    expect(hit).toMatch(/^warning Billing: context 'Billing' hears Orders\.Placed\./);
    expect(hit).toContain("`policy { read DeadLetter requires … }` to 'Billing'");
  });

  it("are warned about when only the raiser has a durable channel and says nothing", async () => {
    expect(await warned({ orders: DURABLE })).toHaveLength(1);
  });

  it.each([
    ["the listener's context has the line", { billing: GATE }],
    ["the raiser's context has it, on the same deployable", { orders: `${DURABLE} ${GATE}` }],
    ["the event comes on an ephemeral channel only", { orders: LOSSY }],
    ["no caller has a name to give the line", { user: "" }],
    ["the backend keeps no letter", { platform: "java" }],
  ] satisfies [string, Model][])("are not when %s", async (_, m) => {
    expect(await warned(m)).toEqual([]);
  });
});
