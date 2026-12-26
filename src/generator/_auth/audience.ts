// The token-audience rule every OIDC verifier enforces.
//
// The runtime audience is `OIDC_AUDIENCE`, falling back to the value the model
// declares.  The `aud` check is always on: an audience that resolves EMPTY
// rejects every token, it never skips the check, or a token minted for any
// other client of the same issuer would pass.
//
// Five backends, one rule, one rejection reason, kept here so the verifiers
// cannot drift apart on either.

import type { AuthIR } from "../../ir/types/loom-ir.js";

/** The reason a verifier logs (`auth_token_rejected`) when the audience
 *  resolves empty at runtime.  Names every variable that would supply it.
 *  Plain ASCII without quotes or backslashes, so each backend can embed it as a
 *  string literal with `JSON.stringify`. */
export function audienceUnsetReason(auth: AuthIR): string {
  const a = auth.oidc.audience;
  const vars =
    a.kind === "env" && a.env !== "OIDC_AUDIENCE" ? `OIDC_AUDIENCE or ${a.env}` : "OIDC_AUDIENCE";
  return `oidc audience is declared but resolved empty: set ${vars}`;
}
