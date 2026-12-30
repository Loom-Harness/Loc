// The tenancy facts a macro reads through `ExpandContext.facts`, for the host
// it runs on: the tenancy the host's context belongs to.  The expander and the
// editor's unfold both ask here, so an unfold prints what expansion writes.
//
// A host of no context (an api, a ui) belongs to no single tenancy once a
// project declares several, so asking it for one throws: an `undefined` there
// would read as "no tenancy" and leave out what the macro writes for it.

import { type AstNode, AstUtils } from "langium";
import { isBoundedContext } from "../language/generated/ast.js";
import {
  boundDecl,
  type DeclaredTenancy,
  registryNode,
  tenancyAt,
} from "../language/tenancy-scope.js";
import type { MacroFacts } from "./api/define.js";

export function tenancyFacts(
  host: AstNode,
  tenancies: readonly DeclaredTenancy[],
): Pick<
  MacroFacts,
  "tenancyRegistry" | "registryDecl" | "partnership" | "membership" | "memberships" | "registries"
> {
  const all = {
    memberships: tenancies.flatMap((t) => boundDecl(t, "membership") ?? []),
    registries: tenancies.flatMap((t) => boundDecl(t, "registry") ?? []),
  };
  if (tenancies.length > 1 && !AstUtils.getContainerOfType(host, isBoundedContext)) {
    const refuse = (): never => {
      throw new Error(
        `internal: a macro on a ${host.$type} asked for one tenancy of ${tenancies.length}; ` +
          "read `memberships` or `registries`",
      );
    };
    return {
      ...all,
      get tenancyRegistry(): never {
        return refuse();
      },
      get registryDecl(): never {
        return refuse();
      },
      get partnership(): never {
        return refuse();
      },
      get membership(): never {
        return refuse();
      },
    };
  }
  const own = tenancyAt(host, tenancies);
  return {
    ...all,
    tenancyRegistry: boundDecl(own, "registry"),
    registryDecl: registryNode(own),
    partnership: boundDecl(own, "partnership"),
    membership: boundDecl(own, "membership"),
  };
}
