// Whose files a caller who is not signed in may open: those of a row he may read.
//
// A file follows the read rule of the row that holds it.  The download resolves
// the row again for whoever asks (its read scope, its gate, its masks), so what is
// decided here is only which aggregates a visitor is let at, and with it whether
// the route answers without a sign-in at all.

import type { AggregateIR, BoundedContextIR, SystemIR } from "../types/loom-ir.js";
import { type FileHolderContext, holdsFiles } from "../util/file-field.js";
import { byIdRouteFind } from "../util/read-gates.js";
import { classifyTenantStance } from "../util/tenant-stance.js";
import { admitsAnonymous } from "./anonymous-gates.js";
import { needsCaller } from "./caller-reads.js";
import { findLadder, ladderPredicates } from "./gate-ladder.js";
import { rowScopeRestrictions } from "./row-scope.js";

/** Whether a visitor may read rows of `agg` and with them their files: its read is
 *  `requires true`, its rows belong to no tenant, since a visitor has none, and no
 *  filter on them asks who the caller is, since the load could not answer it. */
export function visitorReadsFilesOf(
  agg: AggregateIR,
  ctx: BoundedContextIR & FileHolderContext,
  sys: SystemIR,
): boolean {
  if (agg.isAbstract || !holdsFiles(agg, ctx)) return false;
  const stance = classifyTenantStance(agg, ctx.name, sys);
  if (stance !== "crossTenant" && stance !== "unscoped") return false;
  const find = byIdRouteFind(ctx.repositories.find((r) => r.aggregateName === agg.name));
  if (!admitsAnonymous(ladderPredicates(findLadder(find)))) return false;
  const { restrictions, subtypeRestrictions } = rowScopeRestrictions(agg, ctx.aggregates);
  const named = (name: string): BoundedContextIR | undefined =>
    sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === name);
  return ![...restrictions, ...subtypeRestrictions.map((g) => g.restriction)].some((r) =>
    needsCaller(r.predicate, ctx, named),
  );
}

/** Whether a visitor may open any file `contexts` hold. */
export const visitorsReadFiles = (
  contexts: readonly (BoundedContextIR & FileHolderContext)[],
  sys: SystemIR,
): boolean => contexts.some((c) => c.aggregates.some((a) => visitorReadsFilesOf(a, c, sys)));
