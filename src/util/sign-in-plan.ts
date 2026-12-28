// Whom an API suite's requests are signed in as, and the environment that tells
// the suite: read by every host that runs one with tokens it mints itself.

import type { AccessTokenShape } from "./auth-providers.js";

/** The callers of a run, each as the payload of the token it is signed in with. */
export interface SignInPlan {
  /** What the server expects of an access token beside its claims. */
  token: AccessTokenShape;
  /** The caller of a test that names none. */
  runner: Record<string, unknown>;
  /** One per `as { … }` principal, by its key in the suite. */
  principals: Record<string, Record<string, unknown>>;
}

/** The suite's environment: one token per caller, from `mint`. */
export async function signInEnv(
  plan: SignInPlan,
  mint: (claims: Record<string, unknown>) => Promise<string>,
): Promise<Record<string, string>> {
  const principals: Record<string, string> = {};
  for (const [key, claims] of Object.entries(plan.principals)) principals[key] = await mint(claims);
  return {
    E2E_BEARER_TOKEN: await mint(plan.runner),
    E2E_PRINCIPAL_TOKENS: JSON.stringify(principals),
  };
}
