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
// its signature against the issuer's keys and the claim that names its audience
// (`aud`, else `audienceClaim:`) against the audience.  A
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
  "cognito",
  "custom",
];

/** Providers whose access tokens the verifier cannot accept: Google's are
 *  opaque.  Each is refused by name, since every sign-in would answer 401. */
export const REFUSED_PROVIDERS = ["google"] as const;

/** The claim an access token names its audience in. */
export const AUDIENCE_CLAIM = "aud";

/** The dev realm's mapper that mints the audience, whichever claim carries it. */
export const DECLARED_AUDIENCE_MAPPER = "declared-audience";

/** What a provider's access tokens carry where they differ from `aud` alone. */
export interface AccessTokenShape {
  /** The claim that names the audience. */
  readonly audienceClaim: string;
  /** What `token_use` says on an access token.  A provider that sets it signs
   *  its ID tokens with the same key and says `id` there. */
  readonly tokenUse?: string;
}

/** The shape alone, of a config that carries it. */
export const accessTokenShape = (c: AccessTokenShape): AccessTokenShape => ({
  audienceClaim: c.audienceClaim,
  ...(c.tokenUse === undefined ? {} : { tokenUse: c.tokenUse }),
});

/** How the sign-in talks to a provider where providers differ. */
export interface HandshakeShape {
  /** Ask for `offline_access`, which most providers want before they grant a
   *  refresh token. */
  readonly offlineScope: boolean;
  /** A parameter of the provider's own that names where the browser goes after
   *  sign-out, sent beside the standard `post_logout_redirect_uri`. */
  readonly signOutParam?: string;
}

/** What OpenID Connect says, and every provider without a row below does. */
export const STANDARD_HANDSHAKE: HandshakeShape = { offlineScope: true };

/** Providers that differ from the standard.
 *
 *  AWS Cognito names the app client in `client_id` (its `aud` is there only on a
 *  token bound to a resource), refuses the `offline_access` scope and grants a
 *  refresh token without it, and its sign-out reads `logout_uri`. */
export const PROVIDER_SHAPES: Readonly<
  Record<string, { token: AccessTokenShape; handshake: HandshakeShape }>
> = {
  cognito: {
    token: { audienceClaim: "client_id", tokenUse: "access" },
    handshake: { offlineScope: false, signOutParam: "logout_uri" },
  },
};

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
