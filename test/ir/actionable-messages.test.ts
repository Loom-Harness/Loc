// Messages that name a step the author can take, and no warning on what the
// toolchain wrote.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const model = (
  body: string,
  opts: { enforcement?: string; tenancy?: string; ui?: string } = {},
) => `
system S {
  roles { admin }
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: ${opts.enforcement ?? "opt"} }
  subdomain D {
    ${opts.tenancy ?? ""}
    context C has handlers { ${body} }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required${opts.tenancy ? " tenant: user.tenantId" : ""} }
  ${opts.ui ?? ""}
}`;

const found = async (source: string, code: string) =>
  validateLoomModel(await buildLoomModel(source))
    .filter((d) => d.code === code)
    .map((d) => d.message);

describe("messages an author can act on", () => {
  it("raises no tenancy bypass on the reads a membership entry writes", async () => {
    const source = model(
      `aggregate Org is optimisticallyConcurrent { name: string }
       aggregate Member is tenantOwned { }
       policy Reads(): bool = currentUser.isSystem`,
      {
        tenancy: `permissions { manage }  sensitivity { pii }
          tenancy using Org { membership using Member(manage: manage, profileReaders: Reads) }`,
      },
    );
    const loom = await buildLoomModel(source);
    const written = loom.systems[0]!.subdomains[0]!.contexts[0]!;
    expect(written.workflows.map((w) => w.name)).toContain("MemberEraseEverywhere");
    expect(validateLoomModel(loom).filter((d) => d.code === "loom.tenancy-filter-bypass")).toEqual(
      [],
    );
  });

  it("says a workflow's gate goes on its create, from both sides", async () => {
    const [ungated] = await found(
      model(
        `aggregate Item is optimisticallyConcurrent { n: int }
        workflow Go { create(n: int) { let i = Item.create(n: n) } }`,
        {
          enforcement: "denyByDefault",
        },
      ),
      "loom.default-deny-ungated",
    );
    expect(ungated).toContain("`create(…) requires <expr> { … }`");
    const [header] = await found(
      model(`aggregate Item is optimisticallyConcurrent { n: int }
        workflow Go requires currentUser.isSystem { create(n: int) { let i = Item.create(n: n) } }`),
      "loom.workflow-gate-not-current-user",
    );
    expect(header).toContain("`create(…) requires <expr> { … }`");
  });

  it("suggests the record a mistyped send means", async () => {
    const send = (record: string) =>
      found(
        model(`aggregate Slot is optimisticallyConcurrent has crud { n: int
            operation takeOut(by: int) { n := n - by }
          }
          workflow Go { create(slot: Slot id) { send ${record} { id: slot, by: 1 } } }`),
        "loom.workflow-send-record",
      );
    expect((await send("TakeOutSlot"))[0]).toContain("Did you mean `TakeOut`?");
    expect((await send("TakeOt"))[0]).toContain("Did you mean `TakeOut`?");
    expect((await send("Nope"))[0]).not.toContain("Did you mean");
    expect(await send("TakeOut")).toEqual([]);
  });

  it("names the order of a projection's clauses", async () => {
    const parse = async (clauses: string) =>
      (
        await parseString(
          model(`aggregate Buyer { name: string }
            aggregate Order { buyer: Buyer id  open: bool }
            projection Rows { buyer: string  from Order as o ${clauses} }`),
          { validate: true },
        )
      ).errors.join("\n");
    const join = "join Buyer as b on o.buyer";
    const select = "select buyer = b.name";
    expect(await parse(`${join} where o.open ${select}`)).toContain("'where' goes before 'join'");
    expect(await parse(`${select} ${join}`)).toContain("'join' goes before 'select'");
    expect(await parse(`where o.open ${join} ${select}`)).not.toContain("goes before");
  });
});
