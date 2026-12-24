// The bundled dev Keycloak's demo TENANT (eval-closure item #26).
//
// Under a tenancy the realm used to seed the demo
// user's tenancy claim as `demo-<claim>` — not a uuid — and ship no registry
// row.  Every registry repository's self-scope matches `<registry>.id = <claim>`
// only for a uuid claim, so the demo user's registry list was permanently
// empty, and creating a tenant could not fix it (a created row gets a fresh id).
//
// Pinned on the three halves that must agree on ONE id: the realm attribute,
// the first-boot registry row every backend's seeder writes, and the compose
// `SEED_DATA` that opts the dev stack (and only the dev stack) into it.

import { describe, expect, it } from "vitest";
import { DEMO_TENANT_DATASET, DEMO_TENANT_ID } from "../../src/ir/util/demo-tenant.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string, authBlock: string) => `
system Billing {
  user { id: string  orgId: string  role: string  permissions: string[] }
  ${authBlock}
  subdomain Money {
    tenancy using Org
    permissions { manageOrgs }
    context Invoicing has handlers {
      aggregate Org { name: string  seats: int  active: bool }
      aggregate Invoice is tenantOwned { number: string }
    }
  }
  storage primary { type: postgres }
  resource invState { for: Invoicing, kind: state, use: primary }
  api MoneyApi has routes(of: Money)
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Invoicing]
    serves: MoneyApi
    dataSources: [invState]
    port: 4000
    auth: required
    tenant: user.orgId
  }
}`;

const KEYCLOAK = `auth {
    enforcement: opt
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") }
    claims: { orgId: "org_id" }
  }`;

/** The raw registry INSERT each backend's seeder must carry. */
const ROW = `('${DEMO_TENANT_ID}', 'Demo Org', 0, FALSE`;

describe("the bundled Keycloak's demo tenant exists (#26)", () => {
  it("realm: the tenancy claim is the demo tenant's uuid; permissions stay unseeded", async () => {
    const files = await generateSystemFiles(system("node", KEYCLOAK));
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      users: { attributes?: Record<string, string[]> }[];
    };
    const attrs = realm.users[0]!.attributes ?? {};
    expect(attrs.orgId).toEqual([DEMO_TENANT_ID]);
    // The demo user is deliberately NOT granted permissions — denial must stay
    // demonstrable (keycloak-compose.test.ts carries the full rationale).
    expect(attrs.permissions).toBeUndefined();
    expect(files.get("docker-compose.yml")!).toContain(
      `SEED_DATA: ${JSON.stringify(DEMO_TENANT_DATASET)}`,
    );
  });

  for (const platform of ["node", "dotnet", "java", "python", "elixir"]) {
    it(`${platform}: the seeder writes the matching registry row in its own dataset`, async () => {
      const all = [...(await generateSystemFiles(system(platform, KEYCLOAK))).values()].join("\n");
      expect(all).toContain(ROW);
      expect(all).toContain(DEMO_TENANT_DATASET);
    });
  }

  it("elixir: a raw-only seeds module emits no unused `insert!/3` (mix --warnings-as-errors)", async () => {
    // The demo-tenant row is the context's ONLY seed row and it is `raw`, so
    // nothing calls the domain `insert!/3` guard; emitting it anyway is an
    // unused-function warning that fails the vanilla compile gate
    // (vanilla-tenancy-{hierarchy,registry}).
    const files = await generateSystemFiles(system("elixir", KEYCLOAK));
    const seeds = [...files].find(([p]) => p.endsWith("/invoicing/seeds.ex"))?.[1];
    expect(seeds).toBeDefined();
    expect(seeds).toContain(ROW);
    expect(seeds).not.toContain("insert!(");
  });

  it("elixir: the raw registry INSERT names only the shared columns (no Ecto timestamps)", async () => {
    const files = await generateSystemFiles(system("elixir", KEYCLOAK));
    const seeds = [...files].find(([p]) => p.endsWith("/invoicing/seeds.ex"))?.[1];
    expect(seeds).toContain("Repo.query!(");
    expect(seeds).not.toContain("inserted_at");
  });

  it("elixir: an auditable registry has no timestamps() pair, so the raw INSERT names neither column", async () => {
    const src = system("elixir", KEYCLOAK).replace(
      "aggregate Org { name: string  seats: int  active: bool }",
      "aggregate Org is timestamped, attributed { name: string  seats: int  active: bool }",
    );
    const files = await generateSystemFiles(src);
    const seeds = [...files].find(([p]) => p.endsWith("/invoicing/seeds.ex"))?.[1];
    expect(seeds).toContain(ROW);
    expect(seeds).not.toContain("inserted_at");
  });

  it("no bundled Keycloak (dev stub) ⇒ no demo tenant row and no SEED_DATA", async () => {
    const files = await generateSystemFiles(system("node", ""));
    const all = [...files.values()].join("\n");
    expect(all).not.toContain(DEMO_TENANT_ID);
    expect(files.get("docker-compose.yml")!).not.toContain("SEED_DATA");
  });

  it("a hosted IdP preset (google) bundles the same realm ⇒ the same demo tenant", async () => {
    const files = await generateSystemFiles(
      system(
        "node",
        `auth { enforcement: opt  provider: google  oidc { clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") }  claims: { orgId: "org_id" } }`,
      ),
    );
    const all = [...files.values()].join("\n");
    expect(all).toContain(ROW);
    expect(files.get("docker-compose.yml")!).toContain(
      `SEED_DATA: ${JSON.stringify(DEMO_TENANT_DATASET)}`,
    );
  });
});

// A role catalogue adds one verified dev user per role, registration, and —
// under a tenancy membership — the invite each of those users binds on first
// sign-in.  No booted tier signs into the bundled realm with a seeded invite, so
// the two halves that must agree (the realm user's e-mail, the seeded row's)
// are pinned here.
const MEMBERSHIP = `
system Desk {
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  auth { enforcement: opt  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") } }
  roles { admin grants [membersManage]  clerk }
  subdomain Core {
    tenancy using Org { membership using Member(manage: membersManage) }
    permissions { membersManage  found }
    sensitivity { pii }
    context People has handlers {
      aggregate Org has crud { name: string }
      aggregate Member is tenantOwned { }
      policy { write Org requires currentUser.permissions.contains(permissions.found) }
    }
  }
  api PeopleApi has routes(of: Core)
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  deployable d {
    platform: ${platformSource("node")}
    contexts: [People]
    dataSources: [state]
    serves: PeopleApi
    port: 4000
    auth: required
    tenant: user.tenantId
  }
}`;

describe("the dev realm under a role catalogue", () => {
  it("seeds a verified user per role, allows registration, and invites each user", async () => {
    const files = await generateSystemFiles(MEMBERSHIP);
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      registrationAllowed?: boolean;
      users: { username: string; email: string; emailVerified: boolean }[];
      clients: {
        protocolMappers: { name: string; protocolMapper: string; config: Record<string, string> }[];
      }[];
    };
    expect(realm.registrationAllowed).toBe(true);
    const roleUsers = realm.users.filter((u) => u.username.startsWith("demo-role-"));
    expect(roleUsers.map((u) => [u.username, u.email, u.emailVerified])).toEqual([
      ["demo-role-admin", "demo-role-admin@example.com", true],
      ["demo-role-clerk", "demo-role-clerk@example.com", true],
    ]);
    const verified = realm.clients[0]!.protocolMappers.find(
      (m) => m.name === "claim-emailVerified",
    )!;
    expect(verified.protocolMapper).toBe("oidc-usermodel-property-mapper");
    expect(verified.config["jsonType.label"]).toBe("boolean");
    const all = [...files.values()].join("\n");
    for (const role of ["admin", "clerk"]) {
      expect(all).toMatch(
        new RegExp(
          `'${DEMO_TENANT_ID}', '${role}', '${role}', 'demo-role-${role}@example.com', now\\(\\), 'invited'`,
        ),
      );
    }
  });
});

describe("a person who registers in the dev realm", () => {
  it("gets the claims the verifier requires from the default group", async () => {
    const files = await generateSystemFiles(
      MEMBERSHIP.replace("tenantId: string  ", "tenantId: string  role: string  "),
    );
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      groups?: { name: string; attributes: Record<string, string[]> }[];
      defaultGroups?: string[];
    };
    expect(realm.defaultGroups).toEqual(["/registered"]);
    // Every required claim, and no authority: `none` is in no catalogue.
    expect(realm.groups).toEqual([
      { name: "registered", attributes: { tenantId: [DEMO_TENANT_ID], role: ["none"] } },
    ]);
  });
});
