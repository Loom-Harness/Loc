// The `auth { … }` block of a system whose backend requires sign-in.  The
// validator refuses a model without one (`loom.auth-block-required`), so its
// absence here means an unvalidated model reached an emitter.  A server that
// checks nobody would be the worst answer, so every backend asks here.

import type { AuthIR, SystemIR } from "../../ir/types/loom-ir.js";

export function requiredAuth(sys: Pick<SystemIR, "name" | "auth">): AuthIR {
  if (!sys.auth) {
    throw new Error(`system '${sys.name}': auth: required without an \`auth\` block`);
  }
  return sys.auth;
}
