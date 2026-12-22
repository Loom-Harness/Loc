// The names of the system's role catalogue (`roles { … }`), in declaration
// order.  Names only: which permissions a role carries is the
// effective-permissions plan's (`src/ir/plan/effective-permissions.ts`).

import type { SystemIR } from "../types/loom-ir.js";

export function catalogueRoleNames(sys: Pick<SystemIR, "roles">): string[] {
  return (sys.roles ?? []).map((r) => r.name);
}
