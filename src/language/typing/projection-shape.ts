// The AST-side read shape of a query-time projection — the one rule the
// typing pass uses to type a page body's `QueryView { of: <handle>.<Proj> }`
// read before any `ProjectionIR` exists.

import { PROJECTION_AGGREGATE_OPS } from "../../util/projection-aggregate-ops.js";
import type { Aggregate, Projection, ProjectionSelect } from "../generated/ast.js";
import {
  isAggregate,
  isCallSuffix,
  isNameRef,
  isPostfixChain,
  isProjectionOn,
  isProperty,
} from "../generated/ast.js";

/** Does this `select` aggregate the whole source (`count`, `sum(a.x)`, …)? */
export function isAggregateSelect(s: ProjectionSelect): boolean {
  const e = s.expr;
  if (isNameRef(e)) return e.name === "count";
  if (!isPostfixChain(e) || !isNameRef(e.head) || e.suffixes.length !== 1) return false;
  const call = e.suffixes[0];
  if (!isCallSuffix(call) || !PROJECTION_AGGREGATE_OPS.has(e.head.name)) return false;
  return e.head.name === "count" ? call.args.length === 0 : call.args.length === 1;
}

/** The RESPONSE SHAPE a read of this AST `projection` yields, or `undefined`
 *  when it has no query route.  The AST-side mirror of
 *  `isFrontendReadableProjection` + `projectionReadShape`
 *  (`src/ir/util/projection-read.ts`), which answer the same question over
 *  `ProjectionIR`: the typing pass needs the answer before any `ProjectionIR`
 *  exists, and the language layer cannot reach the IR predicates.
 *  `test/ir/projection-read-shape-parity.test.ts` pins the two to agree over
 *  every projection in the shipped corpus.
 *
 *  ONE row only when every `select` aggregates the whole table and nothing
 *  groups it; every other read answers an array of rows. */
export function astProjectionReadShape(p: Projection): "one" | "many" | undefined {
  // Query-time (a source, no fold handlers) and unkeyed.
  if (!p.source || p.members.some(isProjectionOn) || p.key !== undefined) return undefined;
  if (p.groupBys.length > 0 || p.selects.length === 0) return "many";
  return p.selects.every(isAggregateSelect) ? "one" : "many";
}

/** The aggregate whose rows a projection written without fields answers (no
 *  declared field, no `select`, no `group by`): its row reads like that row,
 *  wherever it is read.  `undefined` for a projection with a shape of its own. */
export function shorthandSource(p: Projection): Aggregate | undefined {
  const src = p.source?.ref;
  return isAggregate(src) &&
    p.groupBys.length === 0 &&
    p.selects.length === 0 &&
    !p.members.some((m) => isProperty(m) || isProjectionOn(m))
    ? src
    : undefined;
}
