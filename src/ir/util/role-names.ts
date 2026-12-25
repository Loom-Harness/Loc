// What outside `src/ir/plan/` may ask of the system's role catalogue
// (`roles { … }`), in declaration order.  Which permissions apply in a frame is
// the effective-permissions plan's (`src/ir/plan/effective-permissions.ts`).

import type { DeclaredSystemIR } from "../types/loom-ir.js";
import { loweredSystem } from "../types/lowered.js";

export function catalogueRoleNames(sys: DeclaredSystemIR): string[] {
  return (loweredSystem(sys).roles ?? []).map((r) => r.name);
}

/** Each role's declared grants, for the attack sweep alone: it checks a booted
 *  app against the declarations, so it may not take its answer from the plan
 *  the app was generated from (`effective-permissions-census.test.ts`). */
export function declaredRoleGrants(sys: DeclaredSystemIR): Record<string, string[]> {
  return Object.fromEntries((loweredSystem(sys).roles ?? []).map((r) => [r.name, r.grants]));
}
