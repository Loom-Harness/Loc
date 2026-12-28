// OIDC providers (D-AUTH-OIDC).
//
// `auth { provider: <name> }` names one of these.  What the model leaves out is
// read from the environment (`OIDC_ENV_DEFAULTS`), so
// `auth { provider: keycloak }` is a whole block, and an explicit
// `oidc { … }` field always wins.  `custom` is any other provider.  No provider
// has an address of its own here: each one's tokens name an issuer per realm or
// tenant, so the deployment supplies it.
//
// The sign-in hands the provider's ACCESS token to the verifier, which checks
// its signature against the issuer's keys and its `aud` against the audience.  A
// provider is offered only when it can issue such a token; `docs/auth.md`
// § "Token audience" names the setting each one needs for it.
//
// Lives in `src/util/` because both the validator (language layer) and
// the lowerer (ir layer) consume it; neither may import "upward".

/** Provider names admissible after `provider:`.  `github` is absent: it is
 *  OAuth2, not OIDC (no `id_token` / JWKS). */
export const KNOWN_PROVIDERS: readonly string[] = [
  "microsoft",
  "entra",
  "auth0",
  "okta",
  "zitadel",
  "keycloak",
  "custom",
];

/** Providers whose access tokens the verifier cannot accept: Google's are
 *  opaque, and an AWS Cognito one names the app client in `client_id`, with no
 *  `aud`.  Each is refused by name, since every sign-in would answer 401. */
export const REFUSED_PROVIDERS = ["google", "cognito"] as const;

/** The scopes a sign-in asks for unless the model's `oidc { scopes: … }` does. */
export const DEFAULT_SCOPES: readonly string[] = ["openid", "email", "profile"];

/** The variables a value the model leaves out is read from: the ones every
 *  backend reads ahead of a declared value, and the compose stack sets. */
export const OIDC_ENV_DEFAULTS = {
  issuer: "OIDC_ISSUER",
  clientId: "OIDC_CLIENT_ID",
  audience: "OIDC_AUDIENCE",
} as const;

/** What a claim at `path` holds, by its name in the token.  `list`: always an array —
 *  Keycloak's own role claims, and `amr`, which OpenID Connect defines as one.  `usually`:
 *  a claim called `roles` or `groups`, which providers fill with an array, though a mapping
 *  at the provider may send one text. */
export function claimHoldsList(path: string): "list" | "usually" | undefined {
  if (/^(?:realm_access|resource_access\..+)\.roles$|^amr$/.test(path)) return "list";
  return /(?:^|[.:/])(?:roles|groups)$/.test(path) ? "usually" : undefined;
}
