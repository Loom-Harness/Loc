// A gate is judged for whoever makes the call: one inside a block that runs as a service
// principal says nothing about the route's caller, and one that principal can never pass
// is refused when the model is compiled.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { anonymousRoutes, entrySurface } from "../../src/ir/plan/entry-surface.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { parseString } from "../_helpers/parse.js";

interface Parts {
  body: string;
  /** The gate of `Booking.confirm(amount)`. */
  confirm?: string;
  header?: string;
  policy?: string;
  more?: string;
}

const model = ({ body, confirm, header, policy, more }: Parts) => `
system S {
  roles { booker grants [bookingsConfirm]  auditor }
  user { id: string  role: string  region: string?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  user Booker { role: booker }
  user Auditor { role: auditor }
  subdomain D {
    permissions { bookingsConfirm  bookingsDrop }
    context C has handlers {
      aggregate Booking {
        guest: string
        amount: int = 0
        create(guest: string) requires currentUser.role == booker { guest := guest }
        operation confirm(amount: int) requires ${confirm ?? "currentUser.role == booker"} { amount := amount }
      }
      ${policy ?? ""}
      command Go { id: Booking id }
      commandHandler Run(cmd: Go) ${header ?? "requires true"} { ${body} }
      ${more ?? ""}
    }
  }
  api A has routes(of: D) { route POST "/go" send C.Go }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 4000  auth: required }
}
language Domain { term Booking { plural: Bookings } }`;

async function isOpen(p: Parts): Promise<boolean> {
  const { model: ast, errors } = await parseString(model(p));
  expect(errors).toEqual([]);
  const declared = enrichLoomModel(lowerModel(ast)).systems[0]!;
  const sys = deployableView(declared, declared.deployables[0]!);
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  return anonymousRoutes(entrySurface({ deployable: sys.deployables[0]!, contexts, sys })).includes(
    "POST /api/go",
  );
}

const errorsOf = async (p: Parts) =>
  (await validate(model(p))).diagnostics.filter((d) => d.severity === "error").map((d) => d.code);

const CALL = "let b = Booking.get(cmd.id)  b.confirm(amount: 1)";
const asBooker = (body: string) => `with currentUser = Booker { ${body} }`;
const READ = "policy { read Booking requires currentUser.role == booker }";

describe("the gates a route asks of its caller", () => {
  it.each<[string, boolean, Parts]>([
    ["a gated call in the block", true, { body: asBooker(CALL) }],
    ["the read policy of what the block reads", true, { body: asBooker(CALL), policy: READ }],
    [
      "the block's own `requires`",
      true,
      { body: asBooker(`requires currentUser.role == booker  ${CALL}`) },
    ],
    ["a block in a branch", true, { body: `if cmd.id == cmd.id { ${asBooker(CALL)} }` }],
    ["the same call outside the block", false, { body: CALL }],
    [
      "a call after the block",
      false,
      { body: `${asBooker(CALL)}  let c = Booking.get(cmd.id)  c.confirm(amount: 1)` },
    ],
    [
      "a load outside the block",
      false,
      { body: `let b = Booking.get(cmd.id)  ${asBooker("b.confirm(amount: 1)")}`, policy: READ },
    ],
    ["a block that runs as the cause", false, { body: `with currentUser = cause { ${CALL} }` }],
    [
      "a cause block in the block",
      false,
      { body: asBooker(`with currentUser = cause { ${CALL} }`) },
    ],
    ["a handler with no gate of its own", false, { body: asBooker(CALL), header: "" }],
    [
      "a handler gated on its caller",
      false,
      { body: asBooker(CALL), header: "requires currentUser.role == auditor" },
    ],
  ])("%s: the route is open to an anonymous caller: %s", async (_name, open, parts) => {
    expect(await isOpen(parts)).toBe(open);
  });
});

describe("loom.service-gate-unsatisfiable", () => {
  const CODE = "loom.service-gate-unsatisfiable";
  it.each<[string, Parts]>([
    ["another role", { body: asBooker(CALL), confirm: "currentUser.role == auditor" }],
    [
      "a permission the role does not grant",
      { body: asBooker(CALL), confirm: "currentUser.permissions.contains(bookingsDrop)" },
    ],
    ["a claim it does not carry", { body: asBooker(CALL), confirm: `currentUser.region == "eu"` }],
    ["the system principal", { body: asBooker(CALL), confirm: "currentUser.isSystem" }],
    [
      "a role beside a test of the argument",
      { body: asBooker(CALL), confirm: "currentUser.role == auditor && amount > 0" },
    ],
    [
      "the innermost block's principal",
      { body: asBooker(`with currentUser = Auditor { ${CALL} }`) },
    ],
    [
      "the read policy",
      { body: `with currentUser = Auditor { let b = Booking.get(cmd.id) }`, policy: READ },
    ],
    ["the block's own `requires`", { body: asBooker("requires currentUser.role == auditor") }],
    [
      "the handler of a command a workflow's block sends",
      {
        body: "",
        confirm: "currentUser.role == auditor",
        more: `command Next { id: Booking id }
      command Start { id: Booking id }
      workflow W { create(s: Start) requires true { ${asBooker("send Next { id: s.id }")} } }
      commandHandler RunNext(n: Next) { let b = Booking.get(n.id)  b.confirm(amount: 1) }`,
      },
    ],
  ])("refuses %s", async (_name, parts) => {
    expect(await errorsOf(parts)).toEqual([CODE]);
  });

  it.each<[string, Parts]>([
    ["its own role", { body: asBooker(CALL) }],
    [
      "a permission its role grants",
      { body: asBooker(CALL), confirm: "currentUser.permissions.contains(bookingsConfirm)" },
    ],
    [
      "a role or a row it may reach",
      { body: asBooker(CALL), confirm: "currentUser.role == auditor || guest == currentUser.id" },
    ],
    [
      "a test of the argument",
      { body: asBooker(CALL), confirm: "currentUser.role == booker && amount > 0" },
    ],
    [
      "its id, which the model does not hold",
      { body: asBooker(CALL), confirm: `currentUser.id == "x"` },
    ],
    [
      "a missing claim that admits",
      { body: asBooker(CALL), confirm: `currentUser.region != "eu"` },
    ],
    [
      "the same gate for the caller",
      { body: `with currentUser = cause { ${CALL} }`, confirm: "currentUser.role == auditor" },
    ],
  ])("admits %s", async (_name, parts) => {
    expect(await errorsOf(parts)).not.toContain(CODE);
  });
});

describe("a public route in a tenant system", () => {
  it("reaches no tenant data through the block either", async () => {
    const { diagnostics } = await validate(`
system S {
  roles { booker }
  user { id: string  role: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  user Booker { role: booker }
  subdomain D {
    tenancy using Org
    context Dir has handlers {
      aggregate Org { name: string  create(name: string) requires currentUser.role == booker { name := name } }
    }
    context C has handlers, multitenancy {
      aggregate Booking { guest: string  create(guest: string) requires currentUser.role == booker { guest := guest } }
      command Go { guest: string }
      commandHandler Run(cmd: Go) requires true {
        with currentUser = Booker { let b = Booking.create(guest: cmd.guest) }
      }
    }
  }
  api A has routes(of: D) { route POST "/go" send C.Go }
  storage pg { type: postgres }
  resource dir { for: Dir, kind: state, use: pg }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node  contexts: [Dir, C]  dataSources: [dir, st]  serves: A  port: 4000  auth: required  tenant: user.tenantId }
}
language Domain { term Booking { plural: Bookings }  term Org { plural: Orgs } }`);
    expect(diagnostics.filter((d) => d.severity === "error").map((d) => d.code)).toEqual([
      "loom.anonymous-route-tenant-data",
    ]);
  });
});
