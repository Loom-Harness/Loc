// ⑤a leaf — lowers the system-level `auth { … }` block (D-AUTH-OIDC)
// into `AuthIR`.  With a `provider:`, a value the model leaves out is read from
// the environment, so a backend always consumes a fully-resolved config.  Pure; imports only
// from the language layer, `src/util/`, and the IR types — never from
// `lower.ts` (the orchestrator imports this).

import {
  type AuthBlock,
  type AuthConfigValue,
  isEnvAuthValue,
} from "../../language/generated/ast.js";
import { menuValue } from "../../language/validators/value-menus.js";
import {
  AUDIENCE_CLAIM,
  DEFAULT_SCOPES,
  OIDC_ENV_DEFAULTS,
  PROVIDER_SHAPES,
  STANDARD_HANDSHAKE,
} from "../../util/auth-providers.js";
import type { AuthIR, AuthValueIR, ClaimMappingIR, OidcConfigIR } from "../types/loom-ir.js";

function lowerAuthValue(v: AuthConfigValue | undefined): AuthValueIR | undefined {
  if (!v) return undefined;
  return isEnvAuthValue(v) ? { kind: "env", env: v.env } : { kind: "literal", value: v.value };
}

/** The effective `auth { enforcement: }` when none is written (M-T3.1). */
export const DEFAULT_ENFORCEMENT: AuthIR["enforcement"] = "denyByDefault";

export function lowerAuth(node: AuthBlock): AuthIR {
  const oidcNode = node.oidc;

  // With a `provider:`, a value the model leaves out comes from the
  // environment.  Without one the validator asks for it.
  const fromEnv = (key: keyof typeof OIDC_ENV_DEFAULTS): AuthValueIR | undefined =>
    node.provider ? { kind: "env", env: OIDC_ENV_DEFAULTS[key] } : undefined;

  const scopes =
    oidcNode && oidcNode.scopes.length > 0
      ? [...oidcNode.scopes]
      : node.provider
        ? [...DEFAULT_SCOPES]
        : [];

  const shape = node.provider ? PROVIDER_SHAPES[node.provider] : undefined;

  const oidc: OidcConfigIR = {
    issuer: lowerAuthValue(oidcNode?.issuer) ?? fromEnv("issuer"),
    clientId: lowerAuthValue(oidcNode?.clientId) ?? fromEnv("clientId"),
    clientSecret: lowerAuthValue(oidcNode?.clientSecret),
    // Every form has one: a token minted for another client of the same issuer
    // is never accepted.
    audience: lowerAuthValue(oidcNode?.audience) ?? {
      kind: "env",
      env: OIDC_ENV_DEFAULTS.audience,
    },
    audienceClaim: oidcNode?.audienceClaim ?? shape?.token.audienceClaim ?? AUDIENCE_CLAIM,
    ...(shape?.token.tokenUse ? { tokenUse: shape.token.tokenUse } : {}),
    handshake: shape?.handshake ?? STANDARD_HANDSHAKE,
    scopes,
  };

  const claims: ClaimMappingIR[] =
    node.claims?.entries.map((e) => ({ field: e.field, path: e.path })) ?? [];

  return {
    provider: node.provider,
    oidc,
    sessions: (menuValue(node, "sessions") ?? "cookie") as AuthIR["sessions"],
    claims,
    // The LANGUAGE DEFAULT is `denyByDefault` — an `auth { … }` block that
    // writes no `enforcement:` gets the deny-by-default posture; the opt-in
    // posture is written explicitly as `enforcement: opt`.  A system with NO
    // `auth { … }` block has no enforcement posture at all (`sys.auth` is
    // undefined).
    enforcement: (menuValue(node, "enforcement") ?? DEFAULT_ENFORCEMENT) as AuthIR["enforcement"],
  };
}
