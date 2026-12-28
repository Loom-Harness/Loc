// Rules that read the list of bodies (`src/ir/util/bodies.ts`) reach every kind
// of body: one row per kind a rule is shown beyond the obvious entry points.

import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

const model = (members: string) => `
system S {
  user { id: string  tenantId: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    context Billing has handlers {
      aggregate Org { name: string }
      ${members}
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  storage box { type: smtp, config: { from: "billing@rm.test" } }
  storage blobs { type: s3, config: { bucket: "b" } }
  resource st { for: Billing, kind: state, use: pg }
  resource mail { for: Billing, kind: mailer, use: box }
  resource files { for: Billing, kind: objectStore, use: blobs }
  deployable d { platform: node, contexts: [Billing], dataSources: [st, mail, files], serves: A, port: 4000, auth: required, tenant: user.tenantId }
}
language Domain {
  term Org { plural: Orgs } term Account { plural: Accounts } term Order { plural: Orders }
  term Line { plural: Lines } term Note { plural: Notes } term Echo { plural: Echos }
}`;

async function found(members: string, code: string): Promise<string[]> {
  const all = (await validate(model(members))).diagnostics;
  return all.filter((d) => d.code === code).map((d) => d.message);
}

/** A domain service that reads the repository, called from `member`. */
const reading = (member: string) => `
      aggregate Account {
        code: string
        unique (code)
        ${member}
      }
      domainService Codes {
        operation taken(c: string): bool { return Account.findBy(code: c) != null }
      }`;

/** An aggregate with a part, and `member` beside it. */
const parted = (member: string) => `
      aggregate Order {
        code: string
        entity Line { qty: int }
        contains lines: Line[]
      }
      ${member}`;

describe("a reading domain service is refused in any aggregate body", () => {
  it.each([
    ["a derived field", "derived dup: bool = Codes.taken(code)"],
    ["an invariant", "invariant Codes.taken(code) == false"],
    ["a function", "function dup(): bool = Codes.taken(code)"],
  ])("%s", async (_, member) => {
    const hits = await found(reading(member), "loom.domain-service-infra-call-from-aggregate");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain("Codes.taken");
  });
});

describe("an entity part is built only by its aggregate, in every body", () => {
  it.each([
    [
      "a command handler",
      "command Mk { }  commandHandler Mk(cmd: Mk) { let l = Line { qty: 1 } }",
      "commandHandler 'Mk'",
    ],
    [
      "a domain service",
      "domainService Lines { operation one(n: int): bool { let l = Line { qty: n } return true } }",
      "Lines/one",
    ],
  ])("%s", async (_, member, where) => {
    const hits = await found(parted(member), "loom.cross-aggregate-entity-part");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain(where);
  });
});

/** Two deployables, so \`orders\` is a typed client of the sibling's api. */
const calling = (member: string) => `
system S {
  subdomain Orders { context Orders has handlers { aggregate Order has crud { code: string } } }
  subdomain Shipping { context Shipping has handlers {
    aggregate Shipment has crud { code: string }
    ${member}
  } }
  api OrdersApi has routes(of: Orders)
  api ShippingApi has routes(of: Shipping)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource shippingState { for: Shipping, kind: state, use: pg }
  resource orders { for: Shipping, kind: api, use: OrdersApi }
  deployable ordersSvc { platform: node, contexts: [Orders], dataSources: [ordersState], serves: OrdersApi, port: 4000 }
  deployable shippingSvc { platform: node, contexts: [Shipping], dataSources: [shippingState, orders], serves: ShippingApi, port: 4001 }
}
language Domain {
  term Order { plural: Orders } term Shipment { plural: Shipments } term Keep { plural: Keeps }
}`;

const made = (code: string) => `orders.createOrder({ code: ${code} }).id`;

describe("an outside effect in a returned value is the body's own", () => {
  it.each([
    [
      "a query handler",
      `query Peek { c: string }  queryHandler Peek(q: Peek): Orders.Order id { return ${made("q.c")} }`,
      "effect-in-query",
    ],
    [
      "a command handler",
      `command Run { c: string }  commandHandler Run(cmd: Run): Orders.Order id { return ${made("cmd.c")} }`,
      "effect-in-transaction",
    ],
  ])("%s", async (_, member, rule) => {
    const all = (await validate(calling(member))).diagnostics;
    expect(all.filter((d) => d.severity === "error" && d.code !== `loom.${rule}`)).toEqual([]);
    expect(all.filter((d) => d.code === `loom.${rule}`)).toHaveLength(1);
  });
});

it("a transactional create that answers with one is told so, and refused where it stands", async () => {
  const all = (
    await validate(
      calling(
        `workflow Keep transactional: default { create(c: string): Orders.Order id { return ${made("c")} } }`,
      ),
    )
  ).diagnostics.map((d) => d.code);
  expect(all).toContain("loom.effect-in-transaction");
  expect(all).toContain("loom.resource-op-outside-workflow");
});

describe("a `with` block is checked in a query handler too", () => {
  it("in a query handler", async () => {
    const hits = await found(
      `query Peek { org: Org id }  queryHandler Peek(q: Peek): int {
        let n = 0
        with currentTenant = q.org { let m = 1 }
        return n
      }`,
      "loom.with-tenant-override",
    );
    expect(hits).toEqual([expect.stringContaining("queryHandler 'Peek'")]);
  });
});

describe("a workflow `create`'s returned value reads its parameters", () => {
  it("a parameter read only there is used", async () => {
    const hits = await found(
      `workflow Echo { create(a: string, b: string): string { let x = a return b } }`,
      "loom.workflow-param-unused",
    );
    expect(hits).toEqual([]);
  });
});
