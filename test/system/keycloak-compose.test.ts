// Bundled dev Keycloak (D-AUTH-OIDC §4.2 — the zero-config quick-start).
// When a system declares an OIDC `auth { … }` block — any provider, hosted
// presets included — the generated docker-compose.yml adds a Keycloak service
// with a pre-provisioned realm + seeded demo user, and points the
// `auth: required` backend at it.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";

async function filesFor(src: string): Promise<Map<string, string>> {
  return generateSystemFiles(src);
}

function system(authBlock: string): string {
  return bindUiApis(`
system Helpdesk {
  roles { agent }
  user { id: string role: string }
  ${authBlock}
  subdomain Support {
    context Tickets has handlers {
      aggregate Ticket { open: bool  operation close() requires currentUser.role == agent { open := false } }
      policy { read Ticket requires currentUser.role == agent }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SApi has routes(of: Support)
  deployable api { platform: node contexts: [Tickets] serves: SApi dataSources: [st] port: 8080 auth: required }
}`);
}

/** Same system plus a react frontend that `targets:` the api — the shape every
 *  scaffolded project has, and the one the post-login redirect needs. */
function systemWithUi(authBlock: string): string {
  return `
system Helpdesk {
  roles { agent }
  user { id: string role: string }
  ${authBlock}
  subdomain Support {
    context Tickets has handlers {
      policy Staff(): bool = currentUser.id != ""
      aggregate Ticket has crud(requires: Staff) { open: bool  derived display: string = "t" }
      policy { read Ticket requires currentUser.id != "" }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SApi has routes(of: Support)
  ui Web has pages(of: [SApi]), home { framework: react  }
  deployable api { platform: node contexts: [Tickets] serves: SApi dataSources: [st] port: 8080 auth: required }
  deployable web { platform: web design: shadcn targets: api ui: Web { SApi: api } port: 3007 auth: ui }
}`;
}

const KEYCLOAK = `auth { provider: keycloak  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") } }`;

describe("bundled dev Keycloak compose", () => {
  it("adds the Keycloak service + realm import + OIDC env under a self-hosted auth block", async () => {
    const files = await filesFor(system(KEYCLOAK));
    const compose = files.get("docker-compose.yml")!;
    expect(compose).toContain("keycloak:");
    expect(compose).toContain("quay.io/keycloak/keycloak");
    expect(compose).toContain("--import-realm");
    // backend points at the bundled IdP via the issuer the browser and the backend both resolve
    expect(compose).toContain('OIDC_ISSUER: "http://keycloak.localhost:8081/realms/helpdesk"');
    expect(compose).toContain('OIDC_CLIENT_ID: "helpdesk-app"');
    expect(compose).toContain("KC_HOSTNAME: http://keycloak.localhost:8081");
    // Inside the network the same name is an alias of the service, listening
    // on the published port.
    expect(compose).toContain("aliases:\n          - keycloak.localhost");
    expect(compose).toContain('- "8081:8081"');
    // realm import: a client + a seeded demo user
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      realm: string;
      clients: { clientId: string }[];
      users: { username: string }[];
    };
    expect(realm.realm).toBe("helpdesk");
    expect(realm.clients[0]!.clientId).toBe("helpdesk-app");
    expect(realm.users[0]!.username).toBe("demo");
  });

  it("moves Keycloak off a host port a deployable already publishes (no bind collision)", async () => {
    // Regression: Keycloak defaulted to host 8081, which is also the Java
    // backend's default port — a system with auth + a deployable on 8081 mapped
    // both services to 8081 and `docker compose up` failed ("port is already
    // allocated").  Keycloak must skip used ports; here it lands on 8082.
    const src = bindUiApis(`
system Helpdesk {
  roles { agent }
  user { id: string role: string }
  ${KEYCLOAK}
  subdomain Support {
    context Tickets has handlers {
      aggregate Ticket { open: bool  operation close() requires currentUser.role == agent { open := false } }
      policy { read Ticket requires currentUser.role == agent }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SApi has routes(of: Support)
  deployable api { platform: java contexts: [Tickets] serves: SApi dataSources: [st] port: 8081 auth: required }
}`);
    const compose = (await filesFor(src)).get("docker-compose.yml")!;
    // Keycloak relocated to 8082; the Java backend keeps 8081.
    expect(compose).toContain('- "8082:8080"');
    expect(compose).toContain("KC_HOSTNAME: http://host.docker.internal:8082");
    expect(compose).toContain('OIDC_ISSUER: "http://host.docker.internal:8082/realms/helpdesk"');
    expect(compose).toContain('- "8081:8080"'); // java_api's own mapping
    // No host port is published by two services.
    const hostPorts = [...compose.matchAll(/- "(\d+):\d+"/g)].map((m) => m[1]);
    expect(new Set(hostPorts).size).toBe(hostPorts.length);
  });

  it("injects a declared literal audience into access tokens via a protocol mapper", async () => {
    // The generated verifiers VALIDATE the declared `audience:` (jose
    // `jwtVerify({ audience })`, .NET `ValidateAudience`) — Keycloak's
    // default `aud` is `account`, so without a mapper every token from the
    // bundled dev realm 401s (caught live by the parity 403 test).
    const files = await filesFor(
      system(
        `auth { provider: keycloak  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: "helpdesk-api" } }`,
      ),
    );
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      clients: { protocolMappers?: { protocolMapper: string; config: Record<string, string> }[] }[];
    };
    // Select the audience mapper by TYPE rather than by position/count: the
    // realm also carries one user-attribute mapper per declared `user { … }`
    // claim now (F-022), so `toHaveLength(1)` pinned an incidental total rather
    // than the property under test.
    const mappers = realm.clients[0]!.protocolMappers ?? [];
    const aud = mappers.filter((m) => m.protocolMapper === "oidc-audience-mapper");
    expect(aud).toHaveLength(1);
    expect(aud[0]!.config["included.custom.audience"]).toBe("helpdesk-api");
    expect(aud[0]!.config["access.token.claim"]).toBe("true");
  });

  it("mints the client's own id as the audience when the auth block names none", async () => {
    const files = await filesFor(system(KEYCLOAK));
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      clients: {
        clientId: string;
        protocolMappers?: { protocolMapper: string; config: Record<string, string> }[];
      }[];
    };
    const client = realm.clients[0]!;
    const aud = (client.protocolMappers ?? []).filter(
      (m) => m.protocolMapper === "oidc-audience-mapper",
    );
    expect(aud.map((m) => m.config["included.client.audience"])).toEqual([client.clientId]);
    // What each token-verifying service then expects.
    expect(files.get("docker-compose.yml")!).toContain(`OIDC_AUDIENCE: "${client.clientId}"`);
  });

  // ---------------------------------------------------------------------------
  // F-022 — the dev realm could not exercise the authorization model the same
  // `.ddd` declares: one demo user, no attributes, no claim mappers.  So the
  // stack authenticated and then denied everything, silently.
  // ---------------------------------------------------------------------------

  it("emits NO mapper for a claim the IdP already provides", async () => {
    // The defect this pins cost four CI legs.  `auth-oidc-e2e.ddd` declares
    //
    //     user { id: string  roles: string[]  email: string }
    //     claims: { roles: "realm_access.roles", email: "email" }
    //
    // and `realm_access.roles` is KEYCLOAK'S OWN realm-role claim — the demo
    // user's `user` / `agent` roles, which the gated finds split on.  Emitting a
    // user-attribute mapper onto that path does not ADD the claim, it OVERWRITES
    // the real one with whatever attribute is seeded: the four native
    // `*-oidc-e2e` legs failed with `expected [ 'demo-roles' ] to include
    // 'agent'` — a synthetic seed standing where the IdP's own roles belong.
    //
    // An explicit `claims:` mapping means "the IdP already mints this, here is
    // where"; a mapper for it is by construction wrong.
    const files = await filesFor(`
system Helpdesk {
  roles { agent }
  user { id: string  roles: string[]  tenantId: string  email: string }
  auth {
    provider: keycloak
    oidc { issuer: env("I")  clientId: env("C") }
    claims: { roles: "realm_access.roles", email: "email" }
  }
  subdomain Support {
    context Tickets has handlers {
      policy Staff(): bool = currentUser.id != ""
      aggregate Ticket is optimisticallyConcurrent, has crud(requires: Staff) { subject: string  derived display: string = subject }
      policy { read Ticket requires true }
    }
  }
  storage p { type: postgres }
  resource r { for: Tickets, kind: state, use: p }
  api SApi has routes(of: Support)
  deployable api { platform: node contexts: [Tickets] dataSources: [r] serves: SApi auth: required port: 3000 }
}`);
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      clients: { protocolMappers?: { name: string; config: Record<string, string> }[] }[];
      users: { attributes?: Record<string, string[]> }[];
    };
    const mappers = realm.clients[0]!.protocolMappers ?? [];
    const claimNames = mappers.map((m) => m.config["claim.name"]);

    // The explicitly-mapped claim gets NO mapper and NO seeded attribute.
    expect(claimNames, "a mapper was emitted onto the IdP's own claim path").not.toContain(
      "realm_access.roles",
    );
    expect(mappers.map((m) => m.name)).not.toContain("claim-roles");
    expect(realm.users[0]!.attributes ?? {}).not.toHaveProperty("roles");

    // …and no mapper writes into a NESTED path at all — a dotted claim
    // addresses a structure the IdP owns, however it was reached.
    expect(claimNames.filter((c) => c?.includes("."))).toEqual([]);

    // The unmapped claim still gets one: this must not become "emit nothing",
    // which is the original F-022 defect.
    expect(claimNames).toContain("tenantId");
  });

  it("emits a mapper + a seeded attribute for every declared claim", async () => {
    const files = await filesFor(`
system FieldOps {
  roles { agent }
  user { id: string  email: string  role: string  permissions: string[]  tenantId: string }
  auth { provider: keycloak  oidc { issuer: env("I")  clientId: env("C") } }
  subdomain Ops {
    permissions { workOrderWrite }
    context Work has handlers {
      policy Staff(): bool = currentUser.id != ""
      aggregate Job is optimisticallyConcurrent, has crud(requires: Staff) { title: string  derived display: string = title }
      policy { read Job requires true }
    }
  }
  storage p { type: postgres }
  resource r { for: Work, kind: state, use: p }
  api OpsApi has routes(of: Ops)
  deployable api { platform: node contexts: [Work] dataSources: [r] serves: OpsApi auth: required port: 3000 }
}`);
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      clients: { protocolMappers?: { name: string; config: Record<string, string> }[] }[];
      users: { attributes?: Record<string, string[]>; realmRoles?: string[] }[];
    };
    const byClaim = new Map(
      (realm.clients[0]!.protocolMappers ?? [])
        .filter((m) => m.config["claim.name"] !== undefined)
        .map((m) => [m.config["claim.name"], m.config]),
    );
    const attrs = realm.users[0]!.attributes ?? {};

    // `id` and `email` are Keycloak's to mint (`sub`, the built-in email
    // scope) — a mapper for those would be redundant at best.
    expect([...byClaim.keys()].sort()).toEqual(["permissions", "role", "tenantId"]);

    // An ARRAY claim must be multivalued, or Keycloak mints the list as a
    // single joined string and `permissions.contains(...)` never matches —
    // which looks exactly like a correct denial.
    expect(byClaim.get("permissions")!.multivalued).toBe("true");
    expect(byClaim.get("role")!.multivalued).toBeUndefined();

    // IDENTITY claims are seeded with stable synthetic values — a tenant id
    // that is the same on every boot is what makes tenant-scoped reads return
    // rows, which is the half of F-022 that made multi-tenancy undemonstrable.
    expect(attrs.tenantId).toEqual(["demo-tenant-id"]);

    // AUTHORITY SPLITS IN TWO, and conflating the halves cost a red nightly
    // either way round.
    //
    // The PERMISSION array is not seeded.  Seeding it made the shipped dev
    // principal a SUPERUSER and the cross-backend runtime-authorization gate
    // caught it: showcase's `registerProject` guards on
    // `permissions.contains(manageProjects)`, the demo user held it, and
    // node/.NET/python answered 204 where that gate exists to prove 403.  A
    // seed that grants every permission cannot demonstrate DENIAL — the
    // property an authorization model exists to provide.  So: no permission
    // attribute, and `admin` never joins the realm-roles array the permission
    // claim is minted from.  These two assertions are the denial contract.
    expect(attrs.permissions, "the demo user must not be seeded a permission").toBeUndefined();
    expect(realm.users[0]!.realmRoles).not.toContain("admin");

    // The SCALAR `role` is seeded `admin`, and that is not the same mistake
    // rounded differently.  Nothing but a `currentUser.role` comparison reads
    // it — it is a custom attribute claim, not a realm role — so seeding it
    // cannot widen a permission gate, and the two assertions above still hold
    // with it in place.  Demoting it to `user` (F-022 fallout, 98d2a9aaf) bought
    // no denial and made showcase's role-gated ALLOW paths unsatisfiable:
    // `Build.promote` and `Project.rename` both require `role == "admin"`, so
    // `conformance-full` went red on all five backends for four nights with 10
    // identical 403s, while the permission-gated denial it was protecting was
    // never at risk.
    expect(attrs.role, "the scalar role claim opens the role-gated ALLOW paths").toEqual(["admin"]);

    // …and the MAPPER is still emitted for the unseeded claim: an absent
    // mapper is the original F-022 defect (the claim never appears at all, so
    // a backend reading it sees `null` rather than an empty list).  Present
    // mapper + no grant is a clean denial; no mapper is a silent one.
    expect(byClaim.has("permissions")).toBe(true);
  });

  it("the realm names the same claim the backends read", async () => {
    // The realm and the verifiers are emitted by the same tool from the same
    // declaration; if they disagree on the claim NAME the mapper is inert and
    // the claim still decodes to null.  Derived from the emitted verifier, not
    // hard-coded, so the two halves cannot drift apart.
    const files = await filesFor(`
system FieldOps {
  roles { agent }
  user { id: string  technicianId: string }
  auth { provider: keycloak  oidc { issuer: env("I")  clientId: env("C") } }
  subdomain Ops {
    context Work has handlers {
      policy Staff(): bool = currentUser.id != ""
      aggregate Job is optimisticallyConcurrent, has crud(requires: Staff) { title: string  derived display: string = title }
      policy { read Job requires true }
    }
  }
  storage p { type: postgres }
  resource r { for: Work, kind: state, use: p }
  api OpsApi has routes(of: Ops)
  deployable api { platform: node contexts: [Work] dataSources: [r] serves: OpsApi auth: required port: 3000 }
}`);
    const verifier = files.get("api/platform/auth/oidc.ts")!;
    const read = /technicianId: claimAs\(claim\(payload, "([^"]+)"\)/.exec(verifier);
    expect(read, `verifier does not read the claim:\n${verifier}`).not.toBeNull();

    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      clients: { protocolMappers?: { config: Record<string, string> }[] }[];
    };
    const minted = (realm.clients[0]!.protocolMappers ?? []).map((m) => m.config["claim.name"]);
    expect(minted, "the realm mints a claim the verifier does not read").toContain(read![1]!);
  });

  // A hosted preset's real IdP is not something `docker compose up` can sign
  // in to on a developer's laptop, and a backend accepts nothing but a signed
  // token, so the local stack gets the same bundled realm, and the backend is repointed at it by env.
  it("bundles Keycloak for a hosted provider (auth0) too", async () => {
    const files = await filesFor(
      system(`auth { provider: auth0  oidc { clientId: env("OIDC_CLIENT_ID") } }`),
    );
    const compose = files.get("docker-compose.yml")!;
    expect(compose).toContain("keycloak:");
    expect(compose).toContain('OIDC_ISSUER: "http://keycloak.localhost:8081/realms/helpdesk"');
    expect(files.has("keycloak/realm.json")).toBe(true);
  });

  it("does not bundle Keycloak where nobody signs in", async () => {
    const open = system("")
      .replace(" auth: required", "")
      .replaceAll(" requires currentUser.role == agent", " requires true");
    const files = await filesFor(open);
    expect(files.get("docker-compose.yml")!).not.toContain("keycloak:");
    expect(files.has("keycloak/realm.json")).toBe(false);
  });
  // ---------------------------------------------------------------------------
  // F-024 — the two halves of the login flow are emitted by the same tool and
  // disagreed with each other.  Both assertions below are derived from the
  // OTHER half rather than hard-coded, so they cannot drift back apart.
  // ---------------------------------------------------------------------------

  it("the realm grants every scope the emitted handshake asks for", async () => {
    const files = await filesFor(system(KEYCLOAK));
    const handshake = files.get("api/platform/auth/handshake.ts");
    expect(handshake, "no handshake emitted").toBeDefined();

    // Read the scope list OUT OF THE EMITTED CODE.  Hard-coding
    // `["openid", "offline_access"]` here would pin today's string and say
    // nothing about the invariant: whatever the handshake asks for, the dev
    // realm has to grant.
    const m = /const SCOPES = "([^"]+)"/.exec(handshake!);
    expect(m, `handshake does not declare SCOPES:\n${handshake}`).not.toBeNull();
    const scopes = m![1]!.split(/\s+/).filter(Boolean);
    expect(scopes).toContain("openid");

    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      roles: { realm: { name: string }[] };
      users: { realmRoles: string[] }[];
    };
    const declared = realm.roles.realm.map((r) => r.name);
    const granted = realm.users[0]!.realmRoles;

    // The OIDC standard scopes Keycloak serves from its BUILT-IN default client
    // scopes — they need no realm role, and the emitted handshake adds
    // `email`/`profile` whenever the `user { }` block declares those claims.
    // Anything outside this set, Keycloak gates on a realm role the import has
    // to declare AND grant.
    const STANDARD = new Set(["openid", "profile", "email", "address", "phone"]);
    const roleGated = scopes.filter((x) => !STANDARD.has(x));

    // Today that is exactly `offline_access` — the scope the handshake appends
    // unconditionally so `/refresh` has a token to rotate.  Without the role,
    // the FIRST login the tool's own compose stack can perform dies at token
    // exchange with
    //   CODE_TO_TOKEN_ERROR … "Offline tokens not allowed for the user or client"
    // which reaches the browser as {"error":"token_exchange_failed"} (F-024).
    for (const scope of roleGated) {
      expect(declared, `realm does not declare the '${scope}' role`).toContain(scope);
      expect(granted, `seeded demo user is not granted '${scope}'`).toContain(scope);
    }
    // Non-vacuity: an empty `roleGated` would make the loop above assert
    // nothing, which is how a check like this reads as a pass while covering
    // no scope at all.
    expect(roleGated, "no role-gated scope to check — the loop asserted nothing").toContain(
      "offline_access",
    );
  });

  it("post-login lands on the frontend, not the api root", async () => {
    const files = await filesFor(systemWithUi(KEYCLOAK));
    const compose = files.get("docker-compose.yml")!;
    // The callback runs on the API origin and the handshake's fallback is
    // `?? "/"`, so an unset value redirects a SUCCESSFUL login to the api root
    // — which answers 404.  The frontend's port is known at compose time: it is
    // the deployable that `targets:` this api.
    expect(compose).toContain('OIDC_POST_LOGIN_REDIRECT: "http://localhost:3007/"');
    // …and it must be the FRONTEND's port, not the api's.  Asserting only
    // "contains OIDC_POST_LOGIN_REDIRECT" would pass on the broken value.
    expect(compose).not.toContain('OIDC_POST_LOGIN_REDIRECT: "http://localhost:8080/"');
  });

  it("stays silent when no single frontend targets the api", async () => {
    // No ui at all — there is nothing better than the handshake's own default,
    // and inventing one would be a guess.  The absence is the honest answer.
    const files = await filesFor(system(KEYCLOAK));
    expect(files.get("docker-compose.yml")!).not.toContain("OIDC_POST_LOGIN_REDIRECT:");
  });
});

// ---------------------------------------------------------------------------
// The bundled realm must be USABLE under the
// default `enforcement: denyByDefault`, where every client-reachable member is
// permission-gated.  Four separate gaps made it a wall:
//   1. no seeded principal held any declared permission;
//   2. an id-typed claim was seeded `demo-agent-id`, which no backend's id
//      parse accepts (the .NET / java id types are UUID-backed);
//   3. the user profile dropped every attribute an operator added through the
//      admin console / API (Keycloak 24+ `unmanagedAttributePolicy` unset);
//   4. `audience: env(…)` got no audience mapper, so `aud` stayed `account`
//      and no `OIDC_AUDIENCE` value could match.
// ---------------------------------------------------------------------------

interface RealmDoc {
  roles: { realm: { name: string }[] };
  clients: {
    clientId: string;
    protocolMappers?: { protocolMapper: string; config: Record<string, string> }[];
  }[];
  users: { username: string; realmRoles?: string[]; attributes?: Record<string, string[]> }[];
  components?: Record<string, { providerId: string; config: Record<string, string[]> }[]>;
}

function claimsSystem(user: string, extraAuth = "", audience = ""): string {
  return bindUiApis(`
system Claims {
  roles { agent }
  user { ${user} }
  auth { provider: keycloak  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")${audience} }${extraAuth} }
  subdomain Desk {
    permissions { manageAgents  payClaims }
    context A has handlers {
      policy Staff(): bool = currentUser.id != ""
      aggregate Agent has crud(requires: Staff) { name: string }
      policy { read Agent requires true }
    }
  }
  storage primary { type: postgres }
  resource a { for: A, kind: state, use: primary }
  deployable api { platform: node contexts: [A] dataSources: [a] auth: required port: 3000  serves: none }
}`);
}

async function realmFor(src: string): Promise<RealmDoc> {
  return JSON.parse((await filesFor(src)).get("keycloak/realm.json")!) as RealmDoc;
}

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

describe("bundled dev Keycloak realm — usable under denyByDefault (D8)", () => {
  it("seeds `demo-admin` with every declared permission on the flat claim; `demo` keeps none", async () => {
    const realm = await realmFor(claimsSystem("id: string  role: string  permissions: string[]"));
    const demo = realm.users.find((u) => u.username === "demo")!;
    const admin = realm.users.find((u) => u.username === "demo-admin");
    expect(admin, "an allow-path principal is seeded").toBeDefined();
    expect(admin!.attributes?.permissions).toEqual(["desk.manageAgents", "desk.payClaims"]);
    // `demo`'s denial contract (see "emits a mapper + a seeded attribute …").
    expect(demo.attributes?.permissions).toBeUndefined();
  });

  it("grants the permissions as realm roles when `permissions` reads realm_access.roles", async () => {
    const realm = await realmFor(
      claimsSystem(
        "id: string  permissions: string[]",
        `\n    claims: { permissions: "realm_access.roles" }`,
      ),
    );
    const admin = realm.users.find((u) => u.username === "demo-admin")!;
    expect(admin.realmRoles).toEqual(
      expect.arrayContaining(["desk.manageAgents", "desk.payClaims"]),
    );
    expect(realm.roles.realm.map((r) => r.name)).toEqual(
      expect.arrayContaining(["desk.manageAgents", "desk.payClaims"]),
    );
    // `demo`'s realm roles — the claim the denial gate reads — stay ungranted.
    const demo = realm.users.find((u) => u.username === "demo")!;
    expect(demo.realmRoles).not.toContain("desk.manageAgents");
  });

  it("seeds no `demo-admin` when the system declares no permission", async () => {
    const realm = await realmFor(system(KEYCLOAK));
    // The other user is the catalogue role's (`demo-role-agent`).
    expect(realm.users.map((u) => u.username)).toEqual(["demo", "demo-role-agent"]);
  });

  it("seeds an id-typed claim with a UUID, never `demo-<name>`", async () => {
    const realm = await realmFor(
      claimsSystem("id: string  agentId: Agent id?  seat: int  vip: bool"),
    );
    const attrs = realm.users.find((u) => u.username === "demo")!.attributes!;
    expect(attrs.agentId).toEqual([ZERO_UUID]);
    expect(attrs.seat).toEqual(["0"]);
    expect(attrs.vip).toEqual(["false"]);
  });

  // D16 (#3241): the .NET / java verifiers decode typed claims and REJECT a
  // token whose required typed claim does not decode — so every typed seed
  // must be a value all five backends decode, or the demo users are 401'd.
  it("seeds every typed claim with a value that decodes (datetime, decimal, money, enum, lists)", async () => {
    const realm = await realmFor(
      claimsSystem(
        "id: string  permissions: string[]  since: datetime  limit: decimal  budget: money  big: long  org: guid  tier: Tier  agents: Agent id[]  seats: int[]  label: string",
      ).replace(
        "context A has handlers {",
        "context A has handlers {\n      enum Tier { Gold, Silver }",
      ),
    );
    for (const username of ["demo", "demo-admin"]) {
      const attrs = realm.users.find((u) => u.username === username)!.attributes!;
      expect(attrs.since).toEqual(["2026-01-01T00:00:00Z"]);
      expect(Number.isNaN(Date.parse(attrs.since![0]!))).toBe(false);
      expect(attrs.limit).toEqual(["0"]);
      expect(attrs.budget).toEqual(["0"]);
      expect(attrs.big).toEqual(["0"]);
      expect(attrs.org).toEqual([ZERO_UUID]);
      expect(attrs.tier).toEqual(["Gold"]);
      // A list rides a multivalued mapper: one VALID element of its element type.
      expect(attrs.agents).toEqual([ZERO_UUID]);
      expect(attrs.seats).toEqual(["0"]);
      // A plain string keeps the obviously-synthetic seed.
      expect(attrs.label).toEqual(["demo-label"]);
    }
  });

  it("enables the user profile's unmanagedAttributePolicy (attributes added later survive)", async () => {
    const realm = await realmFor(claimsSystem("id: string  role: string"));
    const up = realm.components?.["org.keycloak.userprofile.UserProfileProvider"];
    expect(up).toHaveLength(1);
    expect(up![0]!.providerId).toBe("declarative-user-profile");
    const config = JSON.parse(up![0]!.config["kc.user.profile.config"]![0]!) as {
      unmanagedAttributePolicy: string;
      attributes: { name: string }[];
    };
    expect(config.unmanagedAttributePolicy).toBe("ENABLED");
    // The import REPLACES the default profile, so the built-ins must be restated.
    expect(config.attributes.map((a) => a.name)).toEqual([
      "username",
      "email",
      "firstName",
      "lastName",
    ]);
  });

  it("an `env(…)` audience mints the client's own id as `aud`", async () => {
    const realm = await realmFor(
      claimsSystem("id: string", "", `  audience: env("OIDC_AUDIENCE")`),
    );
    const client = realm.clients[0]!;
    const aud = (client.protocolMappers ?? []).filter(
      (m) => m.protocolMapper === "oidc-audience-mapper",
    );
    expect(aud).toHaveLength(1);
    expect(aud[0]!.config["included.client.audience"]).toBe(client.clientId);
  });
});

// `audience: env(...)` with nothing setting the variable leaves `aud`
// unchecked on every backend.  The dev stack sets it to the client id the
// realm's audience mapper mints, so the check is on and passes.
describe("bundled Keycloak audience under audience: env(...)", () => {
  it("compose sets OIDC_AUDIENCE to the client id the realm mints into aud", async () => {
    const files = await filesFor(
      system(
        `auth { provider: keycloak  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") } }`,
      ),
    );
    expect(files.get("docker-compose.yml")!).toContain('OIDC_AUDIENCE: "helpdesk-app"');
    const realm = JSON.parse(files.get("keycloak/realm.json")!) as {
      clients: { protocolMappers?: { config: Record<string, string> }[] }[];
    };
    const minted = (realm.clients[0]!.protocolMappers ?? []).map(
      (m) => m.config["included.client.audience"],
    );
    expect(minted).toContain("helpdesk-app");
  });

  it("a literal audience is left to the declared value", async () => {
    const files = await filesFor(
      system(
        `auth { provider: keycloak  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: "helpdesk-api" } }`,
      ),
    );
    expect(files.get("docker-compose.yml")!).not.toContain("OIDC_AUDIENCE:");
  });
});
