// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md) for the predicates that
// pick a caller's rows (`src/ir/plan/row-predicate-masks.ts`): a capability
// filter and a policy rule compare a masked field only through `exposed(…)`.

import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";

interface Shape {
  /** Members of `P`, after `pay`, which is masked. */
  members?: string;
  /** Rules of the context's policy. */
  policy?: string;
  /** More of the context. */
  ctx?: string;
  caps?: string;
  platform?: string;
}

const model = ({ members = "", policy, ctx = "", caps = "", platform = "node" }: Shape) => `
system S {
  roles { hr clerk }
  user { id: string  role: string  desk: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    tenancy using Org
    context Accounts has handlers {
      aggregate Org { name: string }
    }
    context C has handlers, multitenancy {
      aggregate Boss { grade: int mask unless currentUser.role == hr }
      aggregate P ${caps} {
        name: string
        boss: Boss id
        pay: int mask unless currentUser.role == hr
        ${members}
      }
      ${ctx}
      ${policy ? `policy { ${policy} }` : ""}
    }
  }
  storage db { type: postgres }
  resource a { for: Accounts, kind: state, use: db }
  resource c { for: C, kind: state, use: db }
  deployable api { platform: ${platform}  contexts: [Accounts, C]  dataSources: [a, c]  port: 8080
    auth: required  serves: none  tenant: user.tenantId }
}
language Domain {
  term Org { plural: Orgs }  term Boss { plural: Bosses }  term P { plural: Ps }
  term Grant { plural: Grants }
}`;

/** The mask findings of a model: errors by message, `exposed(…)`s by code. */
async function findings(shape: Shape): Promise<{ refused: string[]; exposed: number }> {
  const { diagnostics } = await validate(model(shape));
  const parse = diagnostics.filter((d) => d.code === "loom.parse-error");
  expect(parse).toEqual([]);
  expect(diagnostics.filter((d) => d.code === "loom.mask-exposed-nothing")).toEqual([]);
  return {
    refused: diagnostics.filter((d) => d.code === "loom.mask-flow").map((d) => d.message),
    exposed: diagnostics.filter((d) => d.code === "loom.mask-exposed").length,
  };
}

const GRANT = "aggregate Grant { row: P id  grantee: string mask unless currentUser.role == hr }";

describe("a predicate that picks a caller's rows", () => {
  it.each<[string, Shape, string]>([
    ["a `filter`", { members: "filter this.pay > 10" }, "P.pay"],
    [
      "a filter through a function",
      { members: "function rich(): bool = pay > 10  filter this.rich()" },
      "P.pay",
    ],
    ["a level's `where`", { policy: "allow local on P as p where p.pay > 10" }, "P.pay"],
    [
      "a comparison with the caller's own claim",
      {
        members: "desk: string mask unless currentUser.role == hr",
        policy: "allow local on P as p where p.desk == currentUser.desk",
      },
      "P.desk",
    ],
    ["a write level", { policy: "allow write local on P as p where p.pay > 10" }, "P.pay"],
    [
      "a level for callers the mask refuses",
      { policy: "allow local on P as p when currentUser.role == clerk where p.pay > 10" },
      "P.pay",
    ],
    [
      "a masked field of the aggregate an `exists` asks",
      {
        ctx: GRANT,
        policy:
          "allow on P as p where exists Grant as g where g.row == p.id && g.tenantId == p.tenantId && g.grantee == currentUser.id",
      },
      "Grant.grantee",
    ],
  ])("%s that compares a masked field is refused", async (_, shape, via) => {
    const { refused } = await findings(shape);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain(`'${via}'`);
    expect(refused[0]).toContain("picks the rows of 'P'");
  });

  it.each<[string, Shape]>([
    ["a filter", { members: "filter exposed(this.pay) > 10" }],
    ["a level", { policy: "allow local on P as p where exposed(p.pay) > 10" }],
    ["a write level", { policy: "allow write local on P as p where exposed(p.pay) > 10" }],
  ])("%s that says `exposed(…)` is accepted, with a warning", async (_, shape) => {
    expect(await findings(shape)).toEqual({ refused: [], exposed: 1 });
  });

  it.each<[string, Shape]>([
    ["a clear field", { policy: "allow local on P as p where p.name != currentUser.desk" }],
    [
      "a `when` that admits only callers the mask admits",
      { policy: "allow local on P as p when currentUser.role == hr where p.pay > 10" },
    ],
    [
      "a `where` that does",
      { policy: "allow local on P as p where currentUser.role == hr && p.pay > 10" },
    ],
  ])("%s is no such predicate", async (_, shape) => {
    expect(await findings(shape)).toEqual({ refused: [], exposed: 0 });
  });

  it("is refused on a frozen target too", async () => {
    const shape = { members: "filter this.pay > 10", platform: "java" };
    expect((await findings(shape)).refused).toHaveLength(1);
  });
});

describe("a field the compiler picks rows by", () => {
  it.each<[string, Shape, string, string]>([
    [
      "the owner field of `own`",
      {
        caps: "is attributed",
        members: "createdBy: string mask unless currentUser.role == hr",
        policy: "allow own on P",
      },
      "P.createdBy",
      "allow own on P",
    ],
    [
      "the tenant field",
      { members: "tenantId: string mask unless currentUser.role == hr" },
      "P.tenantId",
      "is tenantOwned",
    ],
  ])("%s cannot be masked", async (_, shape, field, rule) => {
    const { refused } = await findings(shape);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain(`'${field}' cannot be \`mask unless\``);
    expect(refused[0]).toContain(`\`${rule}\``);
  });

  it("an owner field no rule reads can", async () => {
    const members = "createdBy: string mask unless currentUser.role == hr";
    expect((await findings({ caps: "is attributed", members })).refused).toEqual([]);
  });
});

describe("an `exists` over a name two contexts declare", () => {
  // Another deployable's context may declare the name as well, and the IR carries
  // the bare name: the rule is judged by every declaration.
  const MASKED = `context Accounts has handlers {
      aggregate Badge has crud { code: string mask unless currentUser.role == boss }
    }`;
  const CLEAR = "context Far has handlers { aggregate Badge has crud { code: string } }";
  it.each([
    ["the masked declaration first", `${MASKED} ${CLEAR}`],
    ["the clear declaration first", `${CLEAR} ${MASKED}`],
  ])("is refused where one of them masks the field: %s", async (_, contexts) => {
    const { diagnostics } = await validate(`system S {
      roles { boss }
      user { id: string  role: string }
      auth { provider: keycloak }
      subdomain Core {
        ${contexts}
        context Notes has handlers {
          aggregate Memo has crud { t: string }
          policy { allow read on Memo as m where exists Badge as b where b.code == m.t }
        }
      }
      deployable d { platform: node contexts: [Accounts, Notes] serves: none port: 4000 auth: required }
      deployable o { platform: node contexts: [Far] serves: none port: 4001 auth: required }
    }`);
    expect(diagnostics.filter((d) => d.code === "loom.parse-error")).toEqual([]);
    const refused = diagnostics.filter((d) => d.code === "loom.mask-flow").map((d) => d.message);
    expect(refused.join()).toContain("'Badge.code'");
  });
});
