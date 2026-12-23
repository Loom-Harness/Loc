// The built-in access-record library (one of the built-in libraries,
// `builtin-libraries.ts`).  The tenancy registry's context sees it where the
// registry rung (`allow on <Registry> when …`) lets a caller read, and so
// switch into, a tenant other than its home tenant.  Built from
// `ACCESS_RECORD_AGGREGATE` (`src/util/builtin-aggregates.ts`):
//
//   aggregate AccessRecord is tenantOwned {
//     actor: string  reason: string  firstSeen: datetime  lastSeen: datetime
//     count: int
//   }
//   repository AccessRecords for AccessRecord
//   response AccessRecordResponse { …the same fields… }
//
// The operating tenant is the row's tenant.  The switch gate writes the rows; Loom
// code never does (`loom.builtin-readonly`), and the author writes only the
// read gate (`policy { read AccessRecord requires … }`).

import { AstUtils } from "langium";
import {
  type BoundedContext,
  isAggregate,
  isPolicyDecl,
  isSubdomain,
  isSystem,
} from "./generated/ast.js";

/** The tenancy registry's name, as the `tenancy using` block spells it. */
function registryName(ctx: BoundedContext): string | undefined {
  const sys = AstUtils.getContainerOfType(ctx, isSystem);
  for (const m of sys?.members ?? []) {
    if (!isSubdomain(m)) continue;
    const name = m.tenancies[0]?.registry?.$refText;
    if (name) return name;
  }
  return undefined;
}

/** Does `ctx` hold the tenancy registry and its read rung, so a caller may
 *  switch into a foreign tenant and the switch is recorded here? */
export function recordsAccess(ctx: BoundedContext): boolean {
  const registry = registryName(ctx);
  if (!registry) return false;
  if (!ctx.members.some((m) => isAggregate(m) && m.name === registry)) return false;
  return ctx.members.some(
    (m) =>
      isPolicyDecl(m) &&
      m.rules.some(
        (r) =>
          r.effect === "allow" &&
          r.target === registry &&
          r.level === undefined &&
          !r.binding &&
          (r.verb === undefined || r.verb === "read"),
      ),
  );
}
