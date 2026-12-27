// ⑤a leaf — lowers the system-level `auth { … }` block (D-AUTH-OIDC)
// into `AuthIR`.  Resolves a `provider:` preset into concrete OIDC
// endpoints, then layers any explicit `oidc { … }` fields on top so a
// backend always consumes a fully-resolved config.  Pure; imports only
// from the language layer, `src/util/`, and the IR types — never from
// `lower.ts` (the orchestrator imports this).

import {
  type AuthBlock,
  type AuthConfigValue,
  isEnvAuthValue,
} from "../../language/generated/ast.js";
import { menuValue } from "../../language/validators/value-menus.js";
import { lookupPreset, OIDC_ENV_DEFAULTS } from "../../util/auth-providers.js";
import type { AuthIR, AuthValueIR, ClaimMappingIR, OidcConfigIR } from "../types/loom-ir.js";

function lowerAuthValue(v: AuthConfigValue | undefined): AuthValueIR | undefined {
  if (!v) return undefined;
  return isEnvAuthValue(v) ? { kind: "env", env: v.env } : { kind: "literal", value: v.value };
}

/** The effective `auth { enforcement: }` when none is written (M-T3.1). */
export const DEFAULT_ENFORCEMENT: AuthIR["enforcement"] = "denyByDefault";

export function lowerAuth(node: AuthBlock): AuthIR {
  const preset = node.provider ? lookupPreset(node.provider) : undefined;
  const oidcNode = node.oidc;

  // With a `provider:`, a value the model leaves out comes from the
  // environment.  Without one the validator asks for it.
  const fromEnv = (key: keyof typeof OIDC_ENV_DEFAULTS): AuthValueIR | undefined =>
    preset ? { kind: "env", env: OIDC_ENV_DEFAULTS[key] } : undefined;

  // Issuer: an explicit `oidc { issuer }` wins, then a hosted preset's own.
  const issuer: AuthValueIR | undefined =
    lowerAuthValue(oidcNode?.issuer) ??
    (preset?.issuer ? { kind: "literal", value: preset.issuer } : fromEnv("issuer"));

  // Scopes: an explicit list overrides; otherwise the preset's defaults.
  const scopes =
    oidcNode && oidcNode.scopes.length > 0 ? [...oidcNode.scopes] : (preset?.scopes ?? []);

  const oidc: OidcConfigIR = {
    issuer,
    clientId: lowerAuthValue(oidcNode?.clientId) ?? fromEnv("clientId"),
    clientSecret: lowerAuthValue(oidcNode?.clientSecret),
    // A written `oidc { }` block with no `audience:` keeps the check optional
    // (`loom.auth-oidc-no-audience`); with no block at all it is required.
    audience: oidcNode ? lowerAuthValue(oidcNode.audience) : fromEnv("audience"),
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
