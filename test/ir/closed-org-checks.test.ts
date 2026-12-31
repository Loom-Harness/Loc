// Which systems can close a tenant, and where that is refused
// (`src/ir/plan/closed-tenant.ts`; docs/tenancy.md → "Closing a tenant").  What a
// closed tenant answers is booted: the `tenant-closed` corpus fixture and
// `test/behavioral/closed-tenant.mjs`.

import { describe, expect, it } from "vitest";
import { entersUnseenTenant, hostedAskedRegistry } from "../../src/ir/plan/closed-org.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { systemsOf } from "../_helpers/system-view.js";

const REMOTE = "loom.tenancy-registry-remote-unsupported";
const FROZEN = "loom.target-frozen-unsupported";

const source = (o: {
  registry: string;
  platform?: string;
  second?: string;
  bill?: string;
}): string => `
system S {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    context Dir has handlers {
      aggregate Org ${o.registry} has crud(updateOnly: true) { name: string }
      policy { write Org requires currentUser.tenantId == "00000000-0000-4000-8000-0000000000a1" }
    }
    context Bill has handlers {
      aggregate Invoice is tenantOwned has crud { number: string }
      ${o.bill ?? ""}
    }
    context Shared has handlers { aggregate Plan has crud { code: string } }
  }
  api DirApi has routes(of: D)
  storage pg { type: postgres }
  resource d1 { for: Dir, kind: state, use: pg }
  resource b1 { for: Bill, kind: state, use: pg }
  resource s1 { for: Shared, kind: state, use: pg }
  deployable main {
    platform: ${o.platform ?? "node"}  contexts: [Dir, Bill, Shared]  resources: [d1, b1, s1]
    serves: none  port: 3000  auth: required  tenant: user.tenantId
  }
  ${o.second ?? ""}
}
language Domain {
  term Org { plural: Orgs }
  term Invoice { plural: Invoices }
  term Plan { plural: Plans }
}`;

const beside = (contexts: string, resources: string): string => `deployable other {
    platform: node  contexts: [${contexts}]  resources: [${resources}]
    serves: none  port: 3001  auth: required  tenant: user.tenantId
  }`;

async function firing(code: string, src: string) {
  const diags = validateLoomModel(await buildLoomModel(src));
  return diags.filter((d) => d.code === code);
}

describe("a softDeletable registry can be closed only where its rows can be read", () => {
  it("refuses a deployable serving tenant data without the registry", async () => {
    const hits = await firing(
      REMOTE,
      source({ registry: "is softDeletable", second: beside("Bill", "b1") }),
    );
    expect(hits.map((d) => [d.severity, d.source])).toEqual([["error", "S/other"]]);
    expect(hits[0]!.message).toContain("`softDeletable`");
  });

  it("accepts one that serves only shared data, and one that hosts the registry", async () => {
    const shared = source({ registry: "is softDeletable", second: beside("Shared", "s1") });
    expect(await firing(REMOTE, shared)).toEqual([]);
    const hosting = source({ registry: "is softDeletable", second: beside("Dir, Bill", "d1, b1") });
    expect(await firing(REMOTE, hosting)).toEqual([]);
  });

  it("reads the closed state off the members, not the capability's name", async () => {
    const byHand = source({ registry: "", second: beside("Bill", "b1") }).replace(
      "{ name: string }\n      policy",
      "{ name: string  internal isDeleted: bool  filter not this.isDeleted }\n      policy",
    );
    expect((await firing(REMOTE, byHand)).map((d) => d.source)).toEqual(["S/other"]);
  });

  it("asks nothing of a registry with no closed state", async () => {
    const src = source({ registry: "", second: beside("Bill", "b1") });
    expect(await firing(REMOTE, src)).toEqual([]);
  });
});

describe("a request names a tenant only where the registry is", () => {
  const serving = (contexts: string, resources: string): string =>
    source({
      registry: "",
      second: beside(contexts, resources).replace("serves: none", "serves: DirApi"),
    });

  it("refuses a claim source on a deployable without the registry", async () => {
    const hits = await firing(REMOTE, serving("Bill", "b1"));
    expect(hits.map((d) => d.source)).toEqual(["S/other"]);
    expect(hits[0]!.message).toContain("'Dir'");
  });

  it("accepts shared data beside it, and the registry's own deployable", async () => {
    expect(await firing(REMOTE, serving("Shared", "s1"))).toEqual([]);
    expect(await firing(REMOTE, serving("Dir, Bill", "d1, b1"))).toEqual([]);
  });
});

describe("closing a tenant on a frozen backend", () => {
  it("is refused, and a registry without the capability is not", async () => {
    const hits = await firing(FROZEN, source({ registry: "is softDeletable", platform: "java" }));
    expect(hits.map((d) => d.source)).toContain("Dir/Org");
    const plain = await firing(FROZEN, source({ registry: "", platform: "java" }));
    expect(plain.map((d) => d.source)).not.toContain("Dir/Org");
  });
});

describe("a `with currentTenant` block runs only where the registry can be asked", () => {
  const bill = `command BillIn { org: Dir.Org id }
      commandHandler billIn(cmd: BillIn) {
        with currentTenant = cmd.org { let i = Invoice.create(number: "1") }
      }`;
  const registry = "is optimisticallyConcurrent";

  it("refuses the block in a deployable without the registry, and names both ways out", async () => {
    const hits = await firing(REMOTE, source({ registry, bill, second: beside("Bill", "b1") }));
    expect(hits.map((d) => [d.severity, d.source])).toEqual([["error", "S/other"]]);
    expect(hits[0]!.message).toContain("Move 'Bill' to the deployable that hosts 'Dir'");
    expect(hits[0]!.message).toContain("declare the event `is tenantOwned`");
  });

  it("admits it beside the registry, and the split without a block", async () => {
    expect(await firing(REMOTE, source({ registry, bill }))).toEqual([]);
    expect(await firing(REMOTE, source({ registry, second: beside("Bill", "b1") }))).toEqual([]);
  });

  it("says it once when the registry can be closed too", async () => {
    const both = source({ registry: "is softDeletable", bill, second: beside("Bill", "b1") });
    expect(await firing(REMOTE, both)).toHaveLength(1);
  });
});

describe("the registry is asked where only an operation raises an event in another tenant", () => {
  const told = `
system S {
  user { id: string  tenantId: Org id  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    permissions { manage }
    tenancy using Org { partnership using Partner(manage: manage) }
    context Dir has handlers { aggregate Org { name: string } }
    context Links has multitenancy, handlers { aggregate Partner { note: string? } }
    context Shared has handlers { aggregate Plan has crud { code: string } }
    context Bill has multitenancy, handlers {
      event Told { text: string }
      aggregate Note has crud {
        text: string
        operation tell(partner: Dir.Org id) {
          with currentTenant = partner { emit Told { text: text } }
        }
      }
    }
  }
  api DirApi has routes(of: D)
  storage pg { type: postgres }
  resource d1 { for: Dir, kind: state, use: pg }
  resource l1 { for: Links, kind: state, use: pg }
  resource s1 { for: Shared, kind: state, use: pg }
  resource b1 { for: Bill, kind: state, use: pg }
  deployable main {
    platform: node  contexts: [Dir, Links, Shared, Bill]  resources: [d1, l1, s1, b1]
    serves: none  port: 3000  auth: required  tenant: user.tenantId
  }
}`;

  it("on a deployable that hosts both", async () => {
    const [sys] = systemsOf(await buildLoomModel(told));
    expect(hostedAskedRegistry(sys!, ["Dir", "Bill"])?.aggregate.name).toBe("Org");
    expect(hostedAskedRegistry(sys!, ["Bill"])).toBeUndefined();
    expect(hostedAskedRegistry(sys!, ["Dir", "Shared"])).toBeUndefined();
    expect(entersUnseenTenant(sys!, ["Bill"])?.name).toBe("Bill");
  });
});
