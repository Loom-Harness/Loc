// The tenancy facts a macro reads through `ExpandContext.facts`, for the host
// it runs on: the tenancy the host's context belongs to.  The expander and the
// editor's unfold both ask here, so an unfold prints what expansion writes.

import type { AstNode } from "langium";
import { boundAggregate, type DeclaredTenancy, tenancyAt } from "../language/tenancy-scope.js";
import type { MacroFacts } from "./api/define.js";

export function tenancyFacts(
  host: AstNode,
  tenancies: readonly DeclaredTenancy[],
): Pick<MacroFacts, "tenancyRegistry" | "partnership" | "membership" | "memberships"> {
  const own = tenancyAt(host, tenancies);
  return {
    tenancyRegistry: own?.registry || undefined,
    partnership: boundAggregate(own, "partnership"),
    membership: boundAggregate(own, "membership"),
    memberships: new Set(tenancies.flatMap((t) => boundAggregate(t, "membership") ?? [])),
  };
}
