import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import type { Model } from "../../src/language/generated/ast.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { diagText } from "../_helpers/diagnostics.js";
import { parseHelper } from "../_helpers/versioned.js";

// ---------------------------------------------------------------------------
// `auth { … }` block (D-AUTH-OIDC) — grammar + provider-preset lowering +
// the auth validator rules.  Covers the raw-issuer (keycloak) path, a
// hosted preset (google) resolving its issuer, claim mapping, and every
// negative diagnostic the validator emits.
// ---------------------------------------------------------------------------

const services = createDddServices(NodeFileSystem);
const parse = parseHelper<Model>(services.Ddd);

async function parseModel(
  src: string,
): Promise<{ model: Model; errors: string[]; warningCodes: string[] }> {
  const doc = await parse(src, { validation: true });
  const diags = doc.diagnostics ?? [];
  return {
    model: doc.parseResult.value,
    errors: diags.filter((d) => d.severity === 1).map(diagText),
    // CR1-b's `loom.auth-oidc-no-audience` is a WARNING, so it needs its own
    // slice; `errors` above would never contain it.
    warningCodes: diags.filter((d) => d.severity === 2).map((d) => String(d.code ?? "")),
  };
}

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
        sessions: cookie
        claims: { role: "realm_access.roles", email: "email" }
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
    expect(auth.sessions).toBe("cookie");
    expect(auth.enforcement).toBe("denyByDefault");
    expect(auth.claims).toEqual([
      { field: "role", path: "realm_access.roles" },
      { field: "email", path: "email" },
    ]);
    // keycloak preset carries default scopes.
    expect(auth.oidc.scopes).toContain("openid");
  });

  it("resolves a hosted preset's fixed issuer (google)", async () => {
    const { model, errors } = await parseModel(
      system(`auth {
        provider: google
        oidc { clientId: env("CLIENT_ID") }
      }`),
    );
    expect(errors).toEqual([]);
    const auth = lowerModel(model).systems[0]!.auth!;
    expect(auth.oidc.issuer).toEqual({ kind: "literal", value: "https://accounts.google.com" });
    // defaults: sessions=cookie, enforcement=denyByDefault (the language
    // default since M-T3.1; it was `opt`)
    expect(auth.sessions).toBe("cookie");
    expect(auth.enforcement).toBe("denyByDefault");
  });

  it("an explicit oidc.issuer overrides the preset", async () => {
    const { model, errors } = await parseModel(
      system(`auth {
        provider: google
        oidc { issuer: "https://idp.internal", clientId: env("CLIENT_ID") }
      }`),
    );
    expect(errors).toEqual([]);
    const auth = lowerModel(model).systems[0]!.auth!;
    expect(auth.oidc.issuer).toEqual({ kind: "literal", value: "https://idp.internal" });
  });

  const fromEnv = (env: string) => ({ kind: "env", env });

  it("reads what a provider's block leaves out from the environment", async () => {
    const { model, errors, warningCodes } = await parseModel(system("auth { provider: keycloak }"));
    expect(errors).toEqual([]);
    expect(warningCodes).not.toContain("loom.auth-oidc-no-audience");
    const auth = lowerModel(model).systems[0]!.auth!;
    expect(auth.oidc).toMatchObject({
      issuer: fromEnv("OIDC_ISSUER"),
      clientId: fromEnv("OIDC_CLIENT_ID"),
      audience: fromEnv("OIDC_AUDIENCE"),
    });
    expect(auth.enforcement).toBe("denyByDefault");
  });

  it("keeps a hosted provider's own issuer, and every value the model writes", async () => {
    const hosted = await parseModel(system("auth { provider: google }"));
    expect(hosted.errors).toEqual([]);
    expect(lowerModel(hosted.model).systems[0]!.auth!.oidc).toMatchObject({
      issuer: { kind: "literal", value: "https://accounts.google.com" },
      clientId: fromEnv("OIDC_CLIENT_ID"),
    });
    const partial = await parseModel(
      system(`auth { provider: keycloak, oidc { clientId: "desk" } }`),
    );
    expect(partial.errors).toEqual([]);
    // A written block says nothing of an audience, so the check stays optional.
    expect(partial.warningCodes).toContain("loom.auth-oidc-no-audience");
    const oidc = lowerModel(partial.model).systems[0]!.auth!.oidc;
    expect(oidc.issuer).toEqual(fromEnv("OIDC_ISSUER"));
    expect(oidc.clientId).toEqual({ kind: "literal", value: "desk" });
    expect(oidc.audience).toBeUndefined();
  });

  it("lowers `auth: ui` on a deployable to ui mode", async () => {
    // (React `ui:`/`targets:` diagnostics are orthogonal — lowering runs
    // regardless; this asserts the `auth: ui` mode itself lowers.)
    const { model } = await parseModel(
      system(`auth { provider: google, oidc { clientId: env("CID") } }
      deployable web { platform: web design: mantine, auth: ui }`),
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

  // CR1-b / P0-4.  `audience:` is optional, but its default is UNSAFE: with no
  // audience the verifier validates signature / iss / exp and then accepts the
  // token — including one the SAME issuer minted for a different client.  A
  // warning, not an error: single-client deployments are a legitimate shape and
  // every backend can still be switched on with OIDC_AUDIENCE at deploy time.
  // What is not legitimate is the silence — before this the word "audience"
  // appeared in no validator, no IR check and no message in the catalog.
  it("warns when oidc declares no audience (the aud check is then skipped)", async () => {
    const { errors, warningCodes } = await parseModel(
      system(`auth { provider: keycloak, oidc { issuer: "https://idp", clientId: env("C") } }`),
    );
    expect(errors).toEqual([]);
    expect(warningCodes).toContain("loom.auth-oidc-no-audience");
  });

  it("does NOT warn once an audience is declared (literal or env)", async () => {
    for (const audience of ['"acme-api"', 'env("OIDC_AUDIENCE")']) {
      const { errors, warningCodes } = await parseModel(
        system(
          `auth { provider: keycloak, oidc { issuer: "https://idp", clientId: env("C"), audience: ${audience} } }`,
        ),
      );
      expect(errors).toEqual([]);
      expect(warningCodes, `audience: ${audience} should silence the warning`).not.toContain(
        "loom.auth-oidc-no-audience",
      );
    }
  });

  it("rejects a claim mapping onto an unknown user field", async () => {
    const { errors } = await parseModel(
      system(`auth {
        provider: google
        oidc { clientId: env("C") }
        claims: { nope: "x" }
      }`),
    );
    expect(errors.some((e) => e.includes("unknown user field 'nope'"))).toBe(true);
  });

  it("rejects two auth blocks in one system", async () => {
    const { errors } = await parseModel(
      system(`auth { provider: google, oidc { clientId: env("C") } }
      auth { provider: google, oidc { clientId: env("C") } }`),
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
        ui W has scaffold(subdomains: [S], api: [SApi]) { }
        deployable web { platform: web design: mantine targets: api ui: W { SApi: api } auth: ui }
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
