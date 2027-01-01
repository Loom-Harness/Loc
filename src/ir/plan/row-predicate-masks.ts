// The predicates that pick a caller's rows, and the masked fields they compare.
//
// Which rows a read answers tells what picked them, and these pick them for
// every read of the aggregate.  A gate would refuse the very callers the rule
// was written for, and only at run time, so the rule itself says that the
// answer may tell: `exposed(m.desk) == currentUser.desk` (D-MASK-FLOW).
//
// They are the parts of the one row scope (`rowScope`): the capability filters,
// each `allow` with its `when` and its `where`, each share, and the two that
// enrichment writes, the tenant floor and the owner test of `own`.  A part that
// holds only for callers the mask admits tells them nothing they may not read:
// the label flow's answer for the conjunction of its `when` and its `where`.
//
// A `secret` in one is `secretFilters`' (`mask-filters.ts`).

import { conditionLabel, type Label, revealsToNobody } from "../enrich/mask-flow.js";
import type { AggregateIR, BoundedContextIR, ExprIR, SystemIR } from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { claimsOf } from "../util/caller-claims.js";
import {
  principalIdType,
  type RowAccess,
  type RowScopePolicy,
  rowScope,
} from "../util/row-scope.js";
import { maskScope } from "./mask-scope.js";

/** A part of a row scope that compares a masked field. */
export interface MaskedRowPredicate {
  aggregate: string;
  /** The rule as written, or the capability whose predicate it is. */
  rule: string;
  /** `<Entity>.<member>` of each masked field. */
  vias: string[];
  /** Nobody wrote the predicate, so no `exposed(…)` can: the mask is what the
   *  field cannot have. */
  generated: boolean;
}

export interface MaskedRowPredicates {
  found: MaskedRowPredicate[];
  /** Every `exposed(…)` in one, with what it accepts. */
  waived: ReadonlyMap<ExprIR, readonly string[]>;
}

interface Part {
  rule: string;
  generated: boolean;
  e: ExprIR;
}

/** `when && where` over the rule's own nodes, which `waived` names. */
function both(when: ExprIR | undefined, where: ExprIR | undefined): ExprIR | undefined {
  if (!when || !where) return when ?? where;
  const bool = { kind: "primitive", name: "bool" } as const;
  return {
    kind: "binary",
    op: "&&",
    left: when,
    right: where,
    leftType: bool,
    rightType: bool,
    resultType: bool,
  };
}

/** The parts of `agg`'s scope for `access`.  The filters every access runs
 *  under are the read's. */
function partsOf(
  agg: AggregateIR,
  access: RowAccess,
  policy: RowScopePolicy,
  sys: SystemIR | undefined,
): Part[] {
  const scope = rowScope(agg, access, policy, principalIdType(sys));
  const levels = access === "read" ? policy.policyReadLevels : policy.policyWriteLevels;
  const { contextFilters, contextFilterOrigins } = loweredAggregate(agg);
  const named = (e: ExprIR): string => {
    const capability = contextFilterOrigins[contextFilters.indexOf(e)];
    return capability ? `is ${capability}` : "filter";
  };
  const written = (rule: string, e: ExprIR | undefined): Part[] =>
    e ? [{ rule, generated: false, e }] : [];
  const generated = (rule: string, e: ExprIR | undefined): Part[] =>
    e ? [{ rule, generated: true, e }] : [];
  const own = levels.find((l) => l.aggregate === agg.name && l.level === "own");
  return [
    ...(access === "read" ? scope.base.flatMap((e) => written(named(e), e)) : []),
    ...levels
      .filter((l) => l.aggregate === agg.name)
      .flatMap((l) => written(l.source, both(l.when, l.where))),
    ...policy.policyRowRules
      .filter((r) => r.aggregate === agg.name && r.access === access)
      .flatMap((r) => written(r.source, r.where)),
    ...generated(`is ${scope.floorOrigin}`, scope.floorOrigin ? scope.floor : undefined),
    ...(own ? generated(own.source, scope.ownCreator) : []),
  ];
}

/** Every part of `ctx`'s row scopes that compares a masked field.  `sys` is the
 *  system's, whose `contexts` an `exists` may read a row of. */
export function maskedRowPredicates(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  sys: SystemIR | undefined,
): MaskedRowPredicates {
  const names = maskScope(ctx, contexts);
  const found = new Map<string, MaskedRowPredicate>();
  const waived = new Map<ExprIR, readonly string[]>();
  for (const agg of ctx.aggregates) {
    const scope = {
      memberLabel: (o: string | undefined, m: string): Label => names.memberLabel(o ?? agg.name, m),
      functionOf: (o: string | undefined, n: string) => names.functionOf(o ?? agg.name, n),
      insideOf: names.insideOf,
      claims: claimsOf(sys),
    };
    for (const access of ["read", "write"] as const) {
      for (const { rule, generated, e } of partsOf(agg, access, ctx, sys)) {
        const label = conditionLabel(e, scope, new Set(), (x, l) => waived.set(x, [...l.keys()]), {
          judges: "caller",
          as: "gate",
        });
        const vias = [...label].filter(([, m]) => !revealsToNobody(m.unless)).map(([via]) => via);
        if (vias.length === 0) continue;
        found.set(`${agg.name} ${rule}`, { aggregate: agg.name, rule, vias, generated });
      }
    }
  }
  return { found: [...found.values()], waived };
}
