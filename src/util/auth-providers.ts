// OIDC provider presets (D-AUTH-OIDC).
//
// `auth { provider: <name> }` names one of these; lowering resolves it
// into the concrete `OidcConfigIR` endpoints so backends never special-
// case a provider name — they always consume an `issuer` (+ scopes).
// Hosted IdPs with a fixed issuer carry it here; self-hosted / per-tenant
// IdPs (`keycloak`, `auth0`, `okta`, …) leave it empty.  `custom` is any
// other provider.  An explicit `oidc { … }` field always overrides the preset,
// and what a model with a `provider:` leaves out is read from the environment
// (`OIDC_ENV_DEFAULTS`), so `auth { provider: keycloak }` is a whole block.
//
// Lives in `src/util/` because both the validator (language layer) and
// the lowerer (ir layer) consume it; neither may import "upward".

export interface OidcPreset {
  /** Fixed issuer URL, or `""` when the deployment supplies one. */
  issuer: string;
  /** Default scopes, used unless the model's `oidc { scopes: … }`
   *  overrides. */
  scopes: string[];
}

const STD_SCOPES = ["openid", "email", "profile"];

/** The shipped provider presets.  `github` is intentionally absent — it
 *  is OAuth2, not OIDC (no `id_token` / JWKS), and is deferred. */
export const OIDC_PRESETS: Readonly<Record<string, OidcPreset>> = {
  google: {
    issuer: "https://accounts.google.com",
    scopes: STD_SCOPES,
  },
  microsoft: {
    issuer: "https://login.microsoftonline.com/common/v2.0",
    scopes: STD_SCOPES,
  },
  entra: {
    issuer: "https://login.microsoftonline.com/common/v2.0",
    scopes: STD_SCOPES,
  },
  auth0: { issuer: "", scopes: STD_SCOPES },
  okta: { issuer: "", scopes: STD_SCOPES },
  zitadel: { issuer: "", scopes: STD_SCOPES },
  cognito: { issuer: "", scopes: STD_SCOPES },
  keycloak: { issuer: "", scopes: STD_SCOPES },
  custom: { issuer: "", scopes: STD_SCOPES },
};

/** The variables a value the model leaves out is read from: the ones every
 *  backend reads ahead of a declared value, and the compose stack sets. */
export const OIDC_ENV_DEFAULTS = {
  issuer: "OIDC_ISSUER",
  clientId: "OIDC_CLIENT_ID",
  audience: "OIDC_AUDIENCE",
} as const;

/** Provider names admissible after `provider:`. */
export const KNOWN_PROVIDERS: readonly string[] = Object.keys(OIDC_PRESETS);

export function isKnownProvider(name: string): boolean {
  return Object.hasOwn(OIDC_PRESETS, name);
}

export function lookupPreset(name: string): OidcPreset | undefined {
  return OIDC_PRESETS[name];
}
