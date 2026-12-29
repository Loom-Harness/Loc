// The dev stack's second demo tenant and the sign-in of a `test e2e … as { … }`
// principal as the dev-realm user that carries its claims.  Applies to a system
// with no frozen backend.  String tier: compose-only wiring that no booted tier
// reads back.

import { describe, expect, it } from "vitest";
import { DEMO_OTHER_TENANT_ID } from "../../src/ir/util/demo-tenant.js";
import { generateSystemFiles } from "../_helpers/index.js";

const SRC = (platform: string, claims: string): string => `
system Shop {
  user { id: string  tenantId: Organization id }
  auth { enforcement: opt  oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Core {
    tenancy using Organization
    context Accounts has handlers { aggregate Organization { name: string } }
    context Sales has multitenancy, handlers { aggregate Order has crud { code: string } }
  }
  api CoreApi has routes(of: Core)
  storage primary { type: postgres }
  resource a { for: Accounts, kind: state, use: primary }
  resource s { for: Sales, kind: state, use: primary }
  deployable api { platform: ${platform} contexts: [Accounts, Sales] dataSources: [a, s] serves: CoreApi auth: required tenant: user.tenantId port: 3000 }
  test e2e "reads as another tenant" against api {
    as ${claims}
    expect(CoreApi.listOrders().total).toBe(0)
  }
}
language D { term Organization { plural: Organizations } term Order { plural: Orders } }
`;

const realmUsers = (files: Map<string, string>): string[] =>
  (JSON.parse(files.get("keycloak/realm.json")!) as { users: { username: string }[] }).users.map(
    (u) => u.username,
  );
const suite = (files: Map<string, string>): string => files.get("e2e/Shop.e2e.test.ts")!;
const seeds = (files: Map<string, string>): string =>
  [...files]
    .filter(([path]) => /seed/i.test(path))
    .map(([, text]) => text)
    .join("\n");

describe("the dev stack's second demo tenant", () => {
  const other = `{ tenantId: "${DEMO_OTHER_TENANT_ID}" }`;

  it("seeds its registry row and its user, and the suite signs in as them", async () => {
    const files = await generateSystemFiles(SRC("node", other));
    expect(realmUsers(files)).toContain("demo-other");
    expect(seeds(files)).toContain(DEMO_OTHER_TENANT_ID);
    expect(suite(files)).toMatch(/PRINCIPAL_USERS[^\n]*"username":"demo-other"/);
  });

  it("names the claims and the realm's users when no user carries them", async () => {
    const out = suite(
      await generateSystemFiles(
        SRC("node", '{ tenantId: "00000000-0000-4000-8000-0000000001a1" }'),
      ),
    );
    expect(out).toContain(
      "const PRINCIPAL_USERS: Record<string, { username: string; password: string }> = {};",
    );
    expect(out).toContain("no dev-realm user carries those claims");
    expect(out).toContain("demo-other {");
  });

  it("is absent with a frozen backend", async () => {
    const files = await generateSystemFiles(SRC("java", other));
    expect(realmUsers(files)).not.toContain("demo-other");
    expect(seeds(files)).not.toContain(DEMO_OTHER_TENANT_ID);
    expect(suite(files)).not.toContain("PRINCIPAL_USERS");
  });
});
