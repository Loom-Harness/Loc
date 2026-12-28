import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCOPES,
  KNOWN_PROVIDERS,
  REFUSED_PROVIDERS,
} from "../../src/util/auth-providers.js";

describe("auth providers", () => {
  it("offers exactly the providers docs/auth.md names a setting for", () => {
    expect([...KNOWN_PROVIDERS].sort()).toEqual([
      "auth0",
      "cognito",
      "custom",
      "entra",
      "keycloak",
      "microsoft",
      "okta",
      "zitadel",
    ]);
  });

  it("offers none it refuses, nor `github` (OAuth2: no id_token, no JWKS)", () => {
    for (const name of [...REFUSED_PROVIDERS, "github"]) {
      expect(KNOWN_PROVIDERS).not.toContain(name);
    }
  });

  it("asks for the OIDC-mandatory `openid` scope", () => {
    expect(DEFAULT_SCOPES).toContain("openid");
  });
});
