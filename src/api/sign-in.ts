// Whom a model's `test e2e` requests are signed in as, for a host that mints
// the tokens itself.

import { toClaimPaths } from "../conformance/run.js";
import { claimPathFor } from "../generator/_auth/claim-types.js";
import {
  declaredE2ePrincipals,
  principalClaimObject,
  testPrincipal,
  testPrincipalShape,
} from "../ir/plan/test-principal.js";
import type { EnrichedLoomModel, TestPrincipalIR } from "../ir/types/loom-ir.js";
import { accessTokenShape } from "../util/auth-providers.js";
import type { SignInPlan } from "../util/sign-in-plan.js";

/** The callers of `sys`'s tests, or undefined when it signs nobody in.  `claims`
 *  are the runner's, by `user` field, over the default test principal's. */
export function signInPlan(
  sys: EnrichedLoomModel["systems"][number],
  claims: Record<string, unknown> = {},
): SignInPlan | undefined {
  const { auth } = sys;
  if (!auth) return undefined;
  const shape = testPrincipalShape(sys);
  const enums = sys.subdomains.flatMap((s) => s.contexts.flatMap((c) => c.enums ?? []));
  const claimPaths = Object.fromEntries(
    (sys.user?.fields ?? []).map((f) => [f.name, claimPathFor(f.name, auth)]),
  );
  const payload = (declared?: TestPrincipalIR, over: Record<string, unknown> = {}) =>
    toClaimPaths(
      { claimPaths },
      { ...principalClaimObject(testPrincipal(shape, declared, enums)), ...over },
    );
  return {
    token: accessTokenShape(auth.oidc),
    runner: payload(undefined, claims),
    principals: Object.fromEntries(
      [...declaredE2ePrincipals(sys)].map(([key, p]) => [key, payload(p)]),
    ),
  };
}
