// `has multitenancy(<Registry>)` names the tenancy a context joins.  With one
// tenancy it says what the bare word says, so the three spellings generate the
// same project; a name that is no registry, or a positional name on any other
// call, is refused.

import { describe, expect, it } from "vitest";
import { loweredAggregate } from "../../src/ir/types/lowered.js";
import { buildLoomModel, generateSystemFiles, parseString } from "../_helpers/index.js";

const system = (join: string, extra = "") => `
system Billing {
  user { id: string  orgId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Money {
    tenancy using Org
    permissions { found }
    context Directory has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      policy { write Org requires currentUser.id != "" }
    }
    context Invoicing has handlers, ${join}${extra} {
      aggregate Invoice is optimisticallyConcurrent, has crud { number: string }
    }
  }
  storage primary { type: postgres }
  resource dirState { for: Directory, kind: state, use: primary }
  resource invState { for: Invoicing, kind: state, use: primary }
  api MoneyApi has routes(of: Money)
  deployable d {
    platform: node
    contexts: [Directory, Invoicing]
    serves: MoneyApi
    dataSources: [dirState, invState]
    port: 4000
    auth: required
    tenant: user.orgId
  }
}`;

const errors = async (src: string) => (await parseString(src)).errors.join("\n");

describe("has multitenancy(<Registry>)", () => {
  it("generates the same project as the bare word, qualified or not", async () => {
    const bare = await generateSystemFiles(system("multitenancy"));
    for (const join of ["multitenancy(Org)", "multitenancy(Money.Org)"]) {
      expect(await generateSystemFiles(system(join)), join).toEqual(bare);
    }
  });

  // Written on the aggregate too, the capability still applies once: a second
  // stamp and filter do not compile on Dapper.
  it("generates the same project when an aggregate also says `is tenantOwned`", async () => {
    const src = system("multitenancy");
    const both = src.replace("Invoice is optimistic", "Invoice is tenantOwned, optimistic");
    expect(both).not.toBe(src);
    const invoice = (await buildLoomModel(both)).systems[0]!.subdomains[0]!.contexts[1]!
      .aggregates[0]!;
    expect(invoice.contextStamps).toHaveLength(1);
    expect(loweredAggregate(invoice).contextFilters).toHaveLength(1);
    expect(await generateSystemFiles(both)).toEqual(await generateSystemFiles(src));
  });

  it("refuses a name that is no tenancy's registry", async () => {
    for (const name of ["Invoice", "Money", "Invoicing.Org"]) {
      expect(await errors(system(`multitenancy(${name})`)), name).toMatch(
        /`has multitenancy\([\w.]+\)` names no tenancy of this system \(registries: 'Org'\)/,
      );
    }
  });

  it("refuses a positional name on any other call", async () => {
    expect(await errors(system("multitenancy", ", softDelete(Org)"))).toMatch(
      /'softDelete' takes named arguments only/,
    );
  });
});
