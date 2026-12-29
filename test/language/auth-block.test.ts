import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { bootRequiredAuthEnv } from "../../src/generator/_auth/boot-required.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { KNOWN_PROVIDERS } from "../../src/util/auth-providers.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { diagText } from "../_helpers/diagnostics.js";
import { parseHelper } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// `auth { … }` block (D-AUTH-OIDC) — grammar + provider-preset lowering +
// the auth validator rules.  Covers the raw-issuer (keycloak) path, what a
// provider reads from the environment, claim mapping, and every
// negative diagnostic the validator emits.
// ---------------------------------------------------------------------------

const services = createDddServices(NodeFileSystem);
const parse = parseHelper<Model>(services.Ddd);

async function parseModel(
  src: string,
): Promise<{ model: Model; errors: string[]; warnings: string[] }> {
  const doc = await parse(src, { validation: true });
  const diags = doc.diagnostics ?? [];
  return {
    model: doc.parseResult.value,
    errors: diags.filter((d) => d.severity === 1).map(diagText),
    warnings: diags.filter((d) => d.severity === 2).map(diagText),
  };
}

const fromEnv = (env: string) => ({ kind: "env", env });

const USER = `user {
    id: string
    role: string
    email: string
  }`;

function system(body: string): string {
  return bindUiApis(`system Acme {\n  ${USER}\n  ${body}\n}`);
}

describe("auth block — parsing & lowering", () => {
  it("resolves a raw keycloak issuer + claims into AuthIR", async () => {
    const { model, errors } = await parseModel(
      system(`auth {
        provider: keycloak
        oidc {
          issuer: env("OIDC_ISSUER")
          clientId: env("OIDC_CLIENT_ID")
        }
        claims: { role: "access.role", email: "email" }
        enforcement: denyByDefault
      }`),
    );
    expect(errors).toEqual([]);
    const sys = lowerModel(model).systems[0]!;
    expect(sys.auth).toBeDefined();
    const auth = sys.auth!;
    expect(auth.provider).toBe("keycloak");
    expect(auth.oidc.issuer).toEqual({ kind: "env", env: "OIDC_ISSUER" });
    expect(auth.oidc.clientId).toEqual({ kind: "env", env: "OIDC_CLIENT_ID" });
    expect(auth.enforcement).toBe("denyByDefault");
    expect(auth.claims).toEqual([
      { field: "role", path: "access.role" },
      { field: "email", path: "email" },
    ]);
    // keycloak preset carries default scopes.
    expect(auth.oidc.scopes).toContain("openid");
  });

  it("reads every provider's issuer from the environment, and keeps a written one", async () => {
    for (const provider of KNOWN_PROVIDERS) {
      const { model, errors } = await parseModel(system(`auth { provider: ${provider} }`));
      expect(errors, provider).toEqual([]);
      const auth = lowerModel(model).systems[0]!.auth!;
      expect(auth.oidc.issuer, provider).toEqual(fromEnv("OIDC_ISSUER"));
      expect(auth.oidc.scopes, provider).toEqual(["openid", "email", "profile"]);
      expect(auth.enforcement).toBe("denyByDefault");
    }
    const written = await parseModel(
      system(
        `auth { provider: entra  oidc { issuer: "https://idp.internal"  scopes: ["openid", "api://desk/use"] } }`,
      ),
    );
    expect(written.errors).toEqual([]);
    const { oidc } = lowerModel(written.model).systems[0]!.auth!;
    expect(oidc.issuer).toEqual({ kind: "literal", value: "https://idp.internal" });
    expect(oidc.scopes).toEqual(["openid", "api://desk/use"]);
  });

  // Their access tokens cannot pass the verifier, so every sign-in would be 401.
  it("refuses a provider whose access token no server can check", async () => {
    const { errors } = await parseModel(system("auth { provider: google }"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("a Google access token is opaque");
  });

  it("names the claim that carries the audience: `aud`, the provider's, or the one written", async () => {
    const oidc = async (body: string) => {
      const { model, errors } = await parseModel(system(`auth { ${body} }`));
      expect(errors).toEqual([]);
      return lowerModel(model).systems[0]!.auth!.oidc;
    };
    const standard = await oidc("provider: keycloak");
    expect(standard.audienceClaim).toBe("aud");
    expect(standard.tokenUse).toBeUndefined();
    const cognito = await oidc("provider: cognito");
    expect(cognito.audienceClaim).toBe("client_id");
    expect(cognito.tokenUse).toBe("access");
    // The value checked there is the same required one.
    expect(cognito.audience).toEqual({ kind: "env", env: "OIDC_AUDIENCE" });
    expect((await oidc('provider: custom oidc { audienceClaim: "cid" }')).audienceClaim).toBe(
      "cid",
    );
  });

  it("refuses an `audienceClaim` that names no claim", async () => {
    for (const claim of ["", "client id"]) {
      const { errors } = await parseModel(
        system(`auth { provider: custom oidc { audienceClaim: "${claim}" } }`),
      );
      expect(errors, claim).toHaveLength(1);
      expect(errors[0]).toContain("names no claim");
    }
  });

  it("reads what a provider's block leaves out from the environment", async () => {
    const { model, errors } = await parseModel(system("auth { provider: keycloak }"));
    expect(errors).toEqual([]);
    const auth = lowerModel(model).systems[0]!.auth!;
    expect(auth.oidc).toMatchObject({
      issuer: fromEnv("OIDC_ISSUER"),
      clientId: fromEnv("OIDC_CLIENT_ID"),
      audience: fromEnv("OIDC_AUDIENCE"),
    });
    expect(auth.enforcement).toBe("denyByDefault");
  });

  it("keeps every value the model writes beside a provider", async () => {
    const partial = await parseModel(
      system(`auth { provider: keycloak, oidc { clientId: "desk" } }`),
    );
    expect(partial.errors).toEqual([]);
    const oidc = lowerModel(partial.model).systems[0]!.auth!.oidc;
    expect(oidc.issuer).toEqual(fromEnv("OIDC_ISSUER"));
    expect(oidc.clientId).toEqual({ kind: "literal", value: "desk" });
    expect(oidc.audience).toEqual(fromEnv("OIDC_AUDIENCE"));
  });

  it("lowers `auth: ui` on a deployable to ui mode", async () => {
    // (React `ui:`/`targets:` diagnostics are orthogonal — lowering runs
    // regardless; this asserts the `auth: ui` mode itself lowers.)
    const { model } = await parseModel(
      system(`auth { provider: auth0, oidc { clientId: env("CID") } }
      deployable web { platform: web design: shadcn, auth: ui }`),
    );
    const dep = lowerModel(model).systems[0]!.deployables.find((d) => d.name === "web")!;
    expect(dep.auth).toEqual({ required: false, ui: true });
  });
});

describe("auth block — validation", () => {
  it("rejects an auth block without a user block", async () => {
    const { errors } = await parseModel(
      `system Acme {
        auth { provider: keycloak, oidc { issuer: "https://idp", clientId: env("C") } }
      }`,
    );
    expect(errors.some((e) => e.includes("requires a `user"))).toBe(true);
  });

  it("rejects an unknown provider", async () => {
    const { errors } = await parseModel(
      system(`auth { provider: facebook, oidc { issuer: "https://idp", clientId: env("C") } }`),
    );
    expect(errors.some((e) => e.includes("unknown auth provider 'facebook'"))).toBe(true);
  });

  it("without a provider, asks for the issuer and the client, naming the short form", async () => {
    for (const block of ["auth { }", "auth { enforcement: opt }", "auth { oidc { } }"]) {
      const { errors } = await parseModel(system(block));
      expect(errors, block).toHaveLength(2);
      expect(errors[0]).toContain("auth { provider: keycloak }");
      expect(errors[0]).toContain("OIDC_ISSUER, OIDC_CLIENT_ID and OIDC_AUDIENCE");
      expect(errors[1]).toContain("clientId");
    }
  });

  // The verifiers check `aud` against this value and the boot check requires it,
  // so a form that lost it would accept a token minted for any other client.
  it("reads the audience from the environment in every form that names none", async () => {
    for (const block of [
      "provider: keycloak",
      'provider: keycloak  oidc { clientId: "desk" }',
      'provider: auth0  oidc { clientId: env("C") }',
      'oidc { issuer: "https://idp"  clientId: env("C") }',
    ]) {
      const { model, errors, warnings } = await parseModel(system(`auth { ${block} }`));
      expect(errors, block).toEqual([]);
      expect(warnings, block).toEqual([]);
      const auth = lowerModel(model).systems[0]!.auth!;
      expect(auth.oidc.audience, block).toEqual(fromEnv("OIDC_AUDIENCE"));
      expect(bootRequiredAuthEnv(auth), block).toContainEqual({
        setting: "audience",
        vars: ["OIDC_AUDIENCE"],
      });
    }
  });

  it("keeps an audience the model writes", async () => {
    for (const [written, lowered] of [
      ['"acme-api"', { kind: "literal", value: "acme-api" }],
      ['env("API_AUD")', { kind: "env", env: "API_AUD" }],
    ] as const) {
      const { model, errors } = await parseModel(
        system(`auth { provider: keycloak  oidc { audience: ${written} } }`),
      );
      expect(errors).toEqual([]);
      expect(lowerModel(model).systems[0]!.auth!.oidc.audience).toEqual(lowered);
    }
  });

  it("rejects a claim mapping onto an unknown user field", async () => {
    const { errors } = await parseModel(
      system(`auth {
        provider: auth0
        oidc { clientId: env("C") }
        claims: { nope: "x" }
      }`),
    );
    expect(errors.some((e) => e.includes("unknown user field 'nope'"))).toBe(true);
  });

  // `user` and `claims` of one field, and what the claim it reads is told.
  it.each([
    ["role: string", 'role: "realm_access.roles"', "error"],
    ["role: string?", 'role: "resource_access.my.app.roles"', "error"],
    ["how: string", 'how: "amr"', "error"],
    ["amr: string", "", "error"],
    ["team: string", 'team: "groups"', "warning"],
    ["team: string", 'team: "https://acme.example/roles"', "warning"],
    ["groups: string", "", "warning"],
    ["groups: string", 'groups: "team"', undefined],
    ["roles: string[]", 'roles: "realm_access.roles"', undefined],
    ["roles: string[]?", 'roles: "realm_access.roles"', undefined],
    ["role: string", 'role: "app.role"', undefined],
    ["role: string", "", undefined],
  ])("a field `%s` reading `%s`: %s", async (field, claims, severity) => {
    const { errors, warnings } = await parseModel(
      bindUiApis(`system Acme {
        user { id: string  ${field} }
        auth { provider: keycloak  claims: { ${claims} } }
      }`),
    );
    const said = (list: string[], text: string) => list.filter((m) => m.includes(text)).length;
    expect(said(errors, "which is always a list")).toBe(severity === "error" ? 1 : 0);
    expect(said(warnings, "which most providers send as a list")).toBe(
      severity === "warning" ? 1 : 0,
    );
  });

  it("rejects two auth blocks in one system", async () => {
    const { errors } = await parseModel(
      system(`auth { provider: auth0, oidc { clientId: env("C") } }
      auth { provider: auth0, oidc { clientId: env("C") } }`),
    );
    expect(errors.some((e) => e.includes("more than one 'auth"))).toBe(true);
  });

  it("rejects auth: ui when the target backend is not auth: required", async () => {
    const { errors } = await parseModel(
      `system Acme {
        ${USER}
        subdomain S { context C has handlers { aggregate Item has crud { name: string } } }
        api SApi has routes(of: S)
        deployable api { platform: node contexts: [C] serves: SApi port: 8080 }
        ui W has pages(of: [SApi]), home { }
        deployable web { platform: web design: shadcn targets: api ui: W { SApi: api } auth: ui }
      }`,
    );
    expect(errors.some((e) => e.includes("auth: ui") && e.includes("not 'auth: required'"))).toBe(
      true,
    );
  });

  it("rejects auth: ui on a backend deployable", async () => {
    const { errors } = await parseModel(
      bindUiApis(`system Acme {
        ${USER}
        subdomain S { context C has handlers { aggregate Item has crud { name: string } } }
        api SApi has routes(of: S)
        deployable api { platform: node contexts: [C] serves: SApi port: 8080 auth: ui }
      }`),
    );
    expect(errors.some((e) => e.includes("only valid on a frontend"))).toBe(true);
  });
});
