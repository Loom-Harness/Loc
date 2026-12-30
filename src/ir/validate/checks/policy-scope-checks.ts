// Row rules, `when` and `own` (D-SHARING) — the checks that keep every rule
// compilable into the one read / write scope predicate enrichment composes
// (`src/ir/enrich/policy-scopes.ts`).
//
//   loom.policy-unknown-aggregate         a row rule's target is not an aggregate
//                                         of the context (`#read` / `#write`)
//   loom.policy-target-not-tenant-owned   …or is neither `is tenantOwned` nor
//                                         the tenant registry: an unscoped
//                                         aggregate's default is already every
//                                         row, so a rule would add nothing
//   loom.policy-row-not-queryable         the `where` is not a query predicate;
//                                         `#no-row` when it never reads the row
//   loom.policy-when-not-caller-only      a `when` reads anything but the caller
//   loom.policy-own-no-creator            `own` on an aggregate with no `createdBy`
//   loom.cross-tenant-rung-ungated      a registry rung with no `when`
//   loom.policy-rung-not-registry         a rung (`allow [write] on X when …`)
//                                         on anything but the tenant registry
//   loom.policy-cross-tenant-unanchored   a row rule not proven a share
//                                         (`src/ir/plan/share-record.ts`)
//   loom.share-create-ungated      a write share whose record's `create`
//                                         does not require write on the row
//   loom.policy-scope-inheritance-unsupported
//                                         a composing rule on a hierarchy member
//   loom.policy-row-cycle                 aggregates whose read scopes reach each
//                                         other through `exists`
//   loom.policy-share-not-shareable       `allow share on X` where X is not
//                                         `shareable`
//   loom.shareable-no-share              `shareable` with no share aggregate
//   loom.shareable-not-tenant-owned       `shareable` on an aggregate whose rows
//                                         every caller already reads
//   loom.share-host-bypass                a projection on another deployable
//                                         reads a shareable aggregate's rows
//
// Policy-function call cycles are refused at the AST (`loom.policy-fn-cycle`).

import { diagMessage } from "../../../diagnostics/messages.js";
import { platformOwnsBackend } from "../../../language/validators/data/platform-rules.js";
import { shareAggregateName } from "../../../util/builtin-type-names.js";
import { provesWriteOf, type ShareProofFailure, shareProof } from "../../plan/share-record.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DeclaredSystemIR,
  ExprIR,
  PolicyReadLevelIR,
  SystemIR,
} from "../../types/loom-ir.js";
import { loweredAggregate } from "../../types/lowered.js";
import { principalMembership, principalTerm } from "../../util/principal-term.js";
import { OWN_CREATOR_FIELD } from "../../util/row-scope.js";
import {
  hasTenantOwned,
  hasTenantRegistry,
  TENANCY_SELF_SCOPE_ORIGIN,
} from "../../util/tenant-stance.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { firstNonQueryablePredicate, firstUnknownColumnRef } from "./shared.js";

export function validatePolicyScopes(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      checkRowRules(ctx, diags, sys.tenancy?.claimField);
      checkLevels(ctx, diags);
      checkScopeCycles(ctx, diags);
      checkSharing(ctx, diags);
    }
  }
  checkShareHosting(sys, diags);
}

/** A shareable aggregate's rows are read through its host's read scope, where
 *  its share rules live.  A query-time projection over it, served by a backend
 *  deployable that does not host its context, reads the table directly — the
 *  shares (and the rest of the scope) never apply — so it is refused. */
function checkShareHosting(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const byName = new Map(contexts.map((c) => [c.name, c]));
  for (const dep of sys.deployables) {
    if (!platformOwnsBackend(dep.platform)) continue;
    for (const name of dep.contextNames) {
      const ctx = byName.get(name);
      for (const p of ctx?.projections ?? []) {
        if (!p.query || (p.query.sourceKind ?? "aggregate") !== "aggregate") continue;
        const home = p.query.sourceContext ?? name;
        if (dep.contextNames.includes(home)) continue;
        const source = byName.get(home)?.aggregates.find((a) => a.name === p.query?.source);
        if (!source?.capabilities.includes("shareable")) continue;
        diags.push({
          severity: "error",
          code: "loom.share-host-bypass",
          message: diagMessage("loom.share-host-bypass", {
            deployable: dep.name,
            projection: p.name,
            aggregate: source.name,
            context: home,
          }),
          source: `${sys.name}/${dep.name}`,
          origin: p.origin,
        });
      }
    }
  }
}

function push(
  diags: LoomDiagnostic[],
  ctx: BoundedContextIR,
  diagCode: string,
  message: string,
): void {
  diags.push({
    severity: "error",
    code: diagCode,
    message,
    source: `${ctx.name}/policy`,
    origin: ctx.origin,
  });
}

function inHierarchy(agg: AggregateIR): boolean {
  return agg.isAbstract === true || agg.extendsAggregate !== undefined;
}

function checkRowRules(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  tenancyClaim: string | undefined,
): void {
  for (const rule of ctx.policyRowRules ?? []) {
    const agg = ctx.aggregates.find((a) => a.name === rule.aggregate);
    if (!agg) {
      push(
        diags,
        ctx,
        "loom.policy-unknown-aggregate",
        rule.access === "write"
          ? diagMessage("loom.policy-unknown-aggregate#write", {
              name: ctx.name,
              source: rule.source,
              aggregate: rule.aggregate,
            })
          : diagMessage("loom.policy-unknown-aggregate#read", {
              name: ctx.name,
              source: rule.source,
              aggregate: rule.aggregate,
            }),
      );
      continue;
    }
    if (
      !hasTenantOwned(agg) &&
      !loweredAggregate(agg).contextFilterOrigins.includes(TENANCY_SELF_SCOPE_ORIGIN)
    ) {
      push(
        diags,
        ctx,
        "loom.policy-target-not-tenant-owned",
        diagMessage("loom.policy-target-not-tenant-owned#row", {
          name: ctx.name,
          source: rule.source,
          aggregate: rule.aggregate,
        }),
      );
      continue;
    }
    if (inHierarchy(agg)) {
      push(
        diags,
        ctx,
        "loom.policy-scope-inheritance-unsupported",
        diagMessage("loom.policy-scope-inheritance-unsupported", {
          source: rule.source,
          aggregate: rule.aggregate,
        }),
      );
      continue;
    }
    const why =
      firstNonQueryablePredicate(rule.where, { admitPrincipalTerms: true }) ??
      unresolvedRef(rule.where) ??
      firstUnknownColumnRef(rule.where, agg, ctx, { allowSelfId: true })?.text;
    if (why) {
      push(
        diags,
        ctx,
        "loom.policy-row-not-queryable",
        diagMessage("loom.policy-row-not-queryable", {
          source: rule.source,
          why: why.startsWith("this.") ? `'${why}' is not a field of '${agg.name}'` : why,
        }),
      );
      continue;
    }
    if (!readsRow(rule.where)) {
      push(
        diags,
        ctx,
        "loom.policy-row-not-queryable",
        diagMessage("loom.policy-row-not-queryable#no-row", {
          source: rule.source,
        }),
      );
      continue;
    }
    const proof = shareProof(rule, ctx, tenancyClaim);
    if (!proof.ok) {
      const why = proofFailure(proof.failure);
      push(
        diags,
        ctx,
        "loom.policy-cross-tenant-unanchored",
        diagMessage("loom.policy-cross-tenant-unanchored", { source: rule.source, why }),
      );
      continue;
    }
    if (rule.access === "write") {
      for (const record of proof.records) {
        const share = ctx.aggregates.find((a) => a.name === record);
        if (!share || share.creates.every((c) => provesWriteOf(c.statements, rule.aggregate)))
          continue;
        push(
          diags,
          ctx,
          "loom.share-create-ungated",
          diagMessage("loom.share-create-ungated", {
            source: rule.source,
            aggregate: rule.aggregate,
            record,
          }),
        );
      }
    }
  }
}

function proofFailure(f: ShareProofFailure): string {
  return diagMessage("loom.policy-cross-tenant-unanchored#why", {
    kind: f.kind,
    record: "record" in f ? f.record : "",
  });
}

function checkLevels(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const levels: PolicyReadLevelIR[] = [
    ...(ctx.policyReadLevels ?? []),
    ...(ctx.policyWriteLevels ?? []),
  ];
  for (const rule of levels) {
    if (rule.level === "crossTenant" && !rule.when) {
      push(
        diags,
        ctx,
        "loom.cross-tenant-rung-ungated",
        diagMessage("loom.cross-tenant-rung-ungated", { source: rule.source }),
      );
    }
    // A rung's `when` is checked whatever its target, a folded projection too.
    const callerWhy = rule.when ? notCallerOnly(rule.when, rule.level === "crossTenant") : null;
    if (callerWhy && rule.level === "crossTenant")
      push(
        diags,
        ctx,
        "loom.policy-when-not-caller-only",
        diagMessage("loom.policy-when-not-caller-only", { source: rule.source, why: callerWhy }),
      );
    const agg = ctx.aggregates.find((a) => a.name === rule.aggregate);
    // The rung opens the tenant registry only (whose read scope admits a
    // switch): any other aggregate or projection reaches another tenant through a
    // share record or by entering the tenant.  An unknown target is reported by
    // the level checks.
    if (rule.level === "crossTenant") {
      const known = agg !== undefined || ctx.projections.some((p) => p.name === rule.aggregate);
      if (!agg || !hasTenantRegistry(agg)) {
        if (known)
          push(
            diags,
            ctx,
            "loom.policy-rung-not-registry",
            diagMessage("loom.policy-rung-not-registry", {
              source: rule.source,
              target: rule.aggregate,
            }),
          );
        continue;
      }
    } else if (!agg || hasTenantRegistry(agg)) continue;
    if ((rule.level !== "local" || rule.when || rule.where) && inHierarchy(agg)) {
      push(
        diags,
        ctx,
        "loom.policy-scope-inheritance-unsupported",
        diagMessage("loom.policy-scope-inheritance-unsupported", {
          source: rule.source,
          aggregate: rule.aggregate,
        }),
      );
      continue;
    }
    if (rule.when && rule.level !== "crossTenant") {
      const why = callerWhy;
      if (why)
        push(
          diags,
          ctx,
          "loom.policy-when-not-caller-only",
          diagMessage("loom.policy-when-not-caller-only", {
            source: rule.source,
            why,
          }),
        );
    }
    if (rule.where) {
      const why =
        firstNonQueryablePredicate(rule.where, { admitPrincipalTerms: true }) ??
        unresolvedRef(rule.where) ??
        firstUnknownColumnRef(rule.where, agg, ctx, { allowSelfId: true })?.text;
      if (why)
        push(
          diags,
          ctx,
          "loom.policy-row-not-queryable",
          diagMessage("loom.policy-row-not-queryable", {
            source: rule.source,
            why: why.startsWith("this.") ? `'${why}' is not a field of '${agg.name}'` : why,
          }),
        );
      else if (!readsRow(rule.where))
        push(
          diags,
          ctx,
          "loom.policy-row-not-queryable",
          diagMessage("loom.policy-row-not-queryable#no-row", { source: rule.source }),
        );
    }
    if (rule.level === "own" && !agg.fields.some((f) => f.name === OWN_CREATOR_FIELD)) {
      push(
        diags,
        ctx,
        "loom.policy-own-no-creator",
        diagMessage("loom.policy-own-no-creator", {
          source: rule.source,
          aggregate: rule.aggregate,
        }),
      );
    }
  }
}

/** `shareable` and the `allow share` gate (D-SHARING): the gate needs a
 *  shareable target and a caller-only `when`; a share opens a row beyond its
 *  tenant, so the aggregate must be tenant-scoped to begin with. */
function checkSharing(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const agg of ctx.aggregates) {
    if (agg.capabilities.includes("shareable") && !hasTenantOwned(agg))
      push(
        diags,
        ctx,
        "loom.shareable-not-tenant-owned",
        diagMessage("loom.shareable-not-tenant-owned", { name: agg.name }),
      );
    const share = shareAggregateName(agg.name);
    if (
      agg.capabilities.includes("shareable") &&
      !ctx.aggregates.some((a) => a.name === share && a.operations.some((o) => o.name === "revoke"))
    )
      push(
        diags,
        ctx,
        "loom.shareable-no-share",
        diagMessage("loom.shareable-no-share", { name: agg.name, share }),
      );
  }
  for (const rule of ctx.policyShareGates ?? []) {
    const agg = ctx.aggregates.find((a) => a.name === rule.aggregate);
    if (!agg?.capabilities.includes("shareable")) {
      push(
        diags,
        ctx,
        "loom.policy-share-not-shareable",
        diagMessage("loom.policy-share-not-shareable", {
          source: rule.source,
          aggregate: rule.aggregate,
        }),
      );
      continue;
    }
    const why = rule.when ? notCallerOnly(rule.when, false) : null;
    if (why)
      push(
        diags,
        ctx,
        "loom.policy-when-not-caller-only",
        diagMessage("loom.policy-when-not-caller-only", { source: rule.source, why }),
      );
  }
}

/** Why `e` is not a caller-only condition, or null when it is one: principal
 *  terms (`currentUser.role == clerk`) and boolean literals combined with
 *  `and` / `or` / `not` / parentheses.  A registry rung (`rung`) may also ask the
 *  caller's permissions. */
function notCallerOnly(e: ExprIR, rung: boolean): string | null {
  if (e.kind === "paren") return notCallerOnly(e.inner, rung);
  if (e.kind === "unary" && e.op === "!") return notCallerOnly(e.operand, rung);
  if (e.kind === "literal" && e.lit === "bool") return null;
  if (e.kind === "binary" && (e.op === "&&" || e.op === "||"))
    return notCallerOnly(e.left, rung) ?? notCallerOnly(e.right, rung);
  if (principalTerm(e) || (rung && principalMembership(e))) return null;
  let rowRead = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "this" || x.kind === "exists" || (x.kind === "ref" && x.refKind === "this-prop"))
      rowRead = true;
  });
  return rowRead ? "it reads the row" : (unresolvedRef(e) ?? "it is not a claim comparison");
}

/** A reference lowering could not resolve — a field of a row with no row in
 *  scope, or a policy function reached through a cycle. */
function unresolvedRef(e: ExprIR): string | null {
  let name: string | null = null;
  walkExprDeep(e, (x) => {
    if (name === null && x.kind === "ref" && x.refKind === "unknown") name = x.name;
  });
  return name === null ? null : `'${name}' does not resolve here`;
}

/** True when the predicate reads the filtered row (a column of `this`). */
function readsRow(e: ExprIR): boolean {
  let hit = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "this" || (x.kind === "ref" && x.refKind === "this-prop")) hit = true;
  });
  return hit;
}

/** `exists` edges between the context's read scopes: each subquery carries the
 *  quantified aggregate's own scope, so a cycle never closes when rendered. */
function checkScopeCycles(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const edges = new Map<string, Set<string>>();
  for (const agg of ctx.aggregates) {
    const out = new Set<string>();
    for (const f of [
      ...loweredAggregate(agg).contextFilters,
      ...(loweredAggregate(agg).writeScopeFilter ? [loweredAggregate(agg).writeScopeFilter] : []),
    ]) {
      walkExprDeep(f, (x) => {
        if (x.kind === "exists" && x.context === undefined) out.add(x.aggregate);
      });
    }
    edges.set(agg.name, out);
  }
  const reported = new Set<string>();
  for (const start of edges.keys()) {
    const path = findCycle(start, edges);
    if (!path) continue;
    const key = [...path].sort().join(",");
    if (reported.has(key)) continue;
    reported.add(key);
    push(
      diags,
      ctx,
      "loom.policy-row-cycle",
      diagMessage("loom.policy-row-cycle", {
        cycle: path.map((n) => `'${n}'`).join(" → "),
      }),
    );
  }
}

function findCycle(start: string, edges: Map<string, Set<string>>): string[] | null {
  const stack: { node: string; path: string[] }[] = [{ node: start, path: [start] }];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const { node, path } = stack.pop()!;
    for (const next of edges.get(node) ?? []) {
      if (next === start) return [...path, start];
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push({ node: next, path: [...path, next] });
    }
  }
  return null;
}
