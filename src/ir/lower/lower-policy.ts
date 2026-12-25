// `policy {}` block rules → the context's policy IR (tenancy.md, D-SHARING).
//
// A pure structural projection: composing the rules into each aggregate's read
// and write scope is enrichment (`policy-scopes.ts`), and every target /
// queryability / caller-only check is phase ⑦.
//
//   read X requires G                  → PolicyReadGateIR   (bare context env)
//   write X requires G                 → PolicyWriteGateIR  (bare context env)
//   deny [write] on X                  → PolicyDenyIR
//   allow [write] <level> on X [when C] → PolicyRead/WriteLevelIR (C in the bare
//                                         context env: no row is in scope, so a
//                                         row field fails to resolve and phase ⑦
//                                         reports it)
//   allow [write] <level> on X as x [when C] where P
//                                      → PolicyRead/WriteLevelIR with `where`
//                                         (P in X's scope, as a row rule's)
//   allow [write] on X [when C]        → PolicyRead/WriteLevelIR, level
//                                         `crossTenant`: the registry rung
//                                         (C in the bare env)
//   allow [write] on X as x where P
//                                      → PolicyRowRuleIR    (P in X's scope, `x`
//                                         resolved to the filtered row `this`)
//   allow share on X [when C]          → PolicyShareGateIR  (C in the bare env)

import type {
  Aggregate,
  BoundedContext,
  Expression,
  PolicyReadRule,
} from "../../language/generated/ast.js";
import { isAggregate, isPolicyDecl } from "../../language/generated/ast.js";
import type {
  ExprIR,
  PolicyDenyIR,
  PolicyLevel,
  PolicyReadGateIR,
  PolicyReadLevelIR,
  PolicyRowRuleIR,
  PolicyShareGateIR,
  PolicyWriteGateIR,
  PolicyWriteLevelIR,
} from "../types/loom-ir.js";
import { mapExprChildren } from "../util/walk.js";
import { lowerExpr } from "./lower-expr.js";
import { cstText, type Env, inAggregate, withLocal } from "./lower-types.js";
import { originFor } from "./origin.js";

export interface LoweredPolicy {
  policyReadLevels: PolicyReadLevelIR[];
  policyWriteLevels: PolicyWriteLevelIR[];
  policyRowRules: PolicyRowRuleIR[];
  policyDenies: PolicyDenyIR[];
  policyReadGates: PolicyReadGateIR[];
  policyShareGates: PolicyShareGateIR[];
  policyWriteGates: PolicyWriteGateIR[];
}

export function lowerPolicyRules(ctx: BoundedContext, env: Env): LoweredPolicy {
  const out: LoweredPolicy = {
    policyReadLevels: [],
    policyWriteLevels: [],
    policyRowRules: [],
    policyDenies: [],
    policyReadGates: [],
    policyShareGates: [],
    policyWriteGates: [],
  };
  for (const m of ctx.members) {
    if (!isPolicyDecl(m)) continue;
    for (const r of m.rules) lowerRule(r, ctx, env, out);
  }
  return out;
}

function lowerRule(r: PolicyReadRule, ctx: BoundedContext, env: Env, out: LoweredPolicy): void {
  // `read X requires G` — who may read X.  The gate runs before any row is
  // loaded, so it lowers in the bare context env.
  if (r.effect === "read") {
    if (r.gate) {
      out.policyReadGates.push({
        aggregate: r.target,
        gate: lowerExpr(r.gate, env),
        source: `read ${r.target} requires ${cstText(r.gate)}`,
        origin: originFor(r),
      });
    }
    return;
  }
  // `write X requires G` — who may write X; the gate twin of the read gate.
  if (r.effect === "write") {
    if (r.gate) {
      out.policyWriteGates.push({
        aggregate: r.target,
        gate: lowerExpr(r.gate, env),
        source: `write ${r.target} requires ${cstText(r.gate)}`,
        origin: originFor(r),
      });
    }
    return;
  }
  const verb = r.verb ? `${r.verb} ` : "";
  // `deny [write] on X` — the deny-wins carve-out, all-or-nothing at the
  // aggregate.  Enrichment applies it after every allow.
  if (r.effect === "deny") {
    out.policyDenies.push({
      aggregate: r.target,
      access: r.verb === "write" ? "write" : "read",
      source: `deny ${verb}on ${r.target}`,
    });
    return;
  }
  // Any other head word is `loom.policy-unknown-rule` (AST phase).
  if (r.effect !== "allow") return;
  // `allow share on X [when C]` — the share gate; C in the bare env.
  if (r.verb === "share" && !r.binding) {
    const when = r.when ? callerCondition(lowerExpr(r.when, env)) : undefined;
    out.policyShareGates.push({
      aggregate: r.target,
      ...(when ? { when } : {}),
      source: `allow share on ${r.target}${r.when ? ` when ${cstText(r.when)}` : ""}`,
    });
    return;
  }
  const access = r.verb === "write" ? "write" : "read";
  const rowPredicate = (row: Expression, binding: string): ExprIR => {
    const agg = ctx.members.find((m): m is Aggregate => isAggregate(m) && m.name === r.target);
    // An unknown target lowers in the bare env; phase ⑦ reports the target.
    const aggEnv = agg ? inAggregate(env, agg) : env;
    const rowEnv = withLocal(aggEnv, binding, "row", {
      kind: "entity",
      name: r.target,
      declKind: "aggregate",
    });
    return rowAsThis(lowerExpr(row, rowEnv), binding);
  };
  // `allow [write] on X [when C]` — the registry rung: a level rule whose
  // level is `crossTenant` (a missing `when` and a target other than the
  // registry are phase ⑦ errors).  A rule still spelled with the removed
  // `crossTenant` word is refused at the AST and lowers the same way.
  if (r.level === undefined && !r.binding) {
    const when = r.when ? callerCondition(lowerExpr(r.when, env)) : undefined;
    const rule = {
      aggregate: r.target,
      level: "crossTenant" as const,
      ...(when ? { when } : {}),
      source: `allow ${verb}on ${r.target}${r.when ? ` when ${cstText(r.when)}` : ""}`,
    };
    if (access === "write") out.policyWriteLevels.push(rule);
    else out.policyReadLevels.push(rule);
    return;
  }
  if (r.level === undefined) {
    if (!r.row || !r.binding) return;
    out.policyRowRules.push({
      aggregate: r.target,
      access,
      binding: r.binding,
      where: rowPredicate(r.row, r.binding),
      source: `allow ${verb}on ${r.target} as ${r.binding} where ${cstText(r.row)}`,
    });
    return;
  }
  const level: PolicyLevel = r.level;
  const when = r.when ? callerCondition(lowerExpr(r.when, env)) : undefined;
  const where = r.row && r.binding ? rowPredicate(r.row, r.binding) : undefined;
  const source =
    `allow ${verb}${level} on ${r.target}` +
    (r.binding ? ` as ${r.binding}` : "") +
    (r.when ? ` when ${cstText(r.when)}` : "") +
    (r.row ? ` where ${cstText(r.row)}` : "");
  const rule = {
    aggregate: r.target,
    level,
    ...(when ? { when } : {}),
    ...(where ? { where } : {}),
    source,
  };
  if (access === "write") out.policyWriteLevels.push(rule);
  else out.policyReadLevels.push(rule);
}

/** A `when` with each bool claim that stands by itself written as the principal
 *  term it means (`currentUser.isSystem` → `currentUser.isSystem == true`), so
 *  every query renderer decides it once per request like any other term. */
function callerCondition(e: ExprIR): ExprIR {
  if (e.kind === "paren") return { ...e, inner: callerCondition(e.inner) };
  if (e.kind === "unary" && e.op === "!") return { ...e, operand: callerCondition(e.operand) };
  if (e.kind === "binary" && (e.op === "&&" || e.op === "||"))
    return { ...e, left: callerCondition(e.left), right: callerCondition(e.right) };
  const isClaim =
    e.kind === "member" && e.receiver.kind === "ref" && e.receiver.refKind === "current-user";
  if (!isClaim) return e;
  const claimType = e.memberType.kind === "optional" ? e.memberType.inner : e.memberType;
  if (claimType.kind !== "primitive" || claimType.name !== "bool") return e;
  return paren({
    kind: "binary",
    op: "==",
    left: e,
    right: { kind: "literal", lit: "bool", value: "true" },
    leftType: e.memberType,
    rightType: claimType,
    resultType: claimType,
  });
}

const paren = (inner: ExprIR): ExprIR => ({ kind: "paren", inner });

/** The rule's `as <row>` binding IS the filtered row: rewrite every reference
 *  to it into `this`, so the predicate is an ordinary row filter every
 *  backend's filter renderer already compiles.  An inner `exists … as <same
 *  name>` rebinds the name, so the rewrite stops at it. */
function rowAsThis(e: ExprIR, binding: string): ExprIR {
  if (e.kind === "ref" && e.refKind === "row" && e.name === binding) return { kind: "this" };
  if (e.kind === "exists" && e.binding === binding) return e;
  return mapExprChildren(e, (c) => rowAsThis(c, binding));
}
