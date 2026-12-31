// Write-time reference admission (docs/tenancy.md → "Reference admission").
//
// A persisted `X id` whose target is `tenantOwned` resolves under the target's
// read scope before the write; the plan (`src/ir/plan/ref-scope.ts`) decides
// the scope.  A reference into another context is checked on save when the
// deployable hosts the producer's context (`foreignReferences`): on the
// writer's storage by a probe, on another one through the producer's read
// port.  One it cannot reach is stored unchecked.  That is reported here rather
// than left silent:
//
//   - a tenant-scoped target: an error under `enforcement: denyByDefault`, a
//     warning under `opt`;
//   - any other target: an error under every enforcement (`#unreachable`,
//     naming the fixes).
//
// A frozen backend does not render the foreign check, so for a context it
// hosts — and for a context no backend hosts — only the context's own tables
// are reachable, as the plan's `scopedReferences` reads them.

import { diagMessage } from "../../../diagnostics/messages.js";
import { factsFor } from "../../../platform/metadata.js";
import { crossContextForeignKeys } from "../../plan/cross-context-fk.js";
import { aggregateAt } from "../../plan/declaration-home.js";
import {
  foreignReferences,
  ownedByTenant,
  referencePath,
  type ScopedReference,
  scopedReferences,
  unreachableStateReferences,
} from "../../plan/ref-scope.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DeclaredSystemIR,
  SystemIR,
} from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type ScopedReferenceTarget = Pick<ScopedReference, "part" | "path" | "target" | "targetContext">;

export function validateRefScopes(sys: SystemIR, diags: LoomDiagnostic[]): void {
  // Under `enforcement: denyByDefault` an unchecked write is a hole in the
  // posture the model asked for, so it does not compile; under `opt` it is
  // reported and the model compiles.
  const strict = sys.auth?.enforcement === "denyByDefault";
  const severity = strict ? "error" : "warning";
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const isTenantScoped = (ctx: BoundedContextIR, ref: ScopedReferenceTarget): boolean => {
    const target = aggregateAt({ name: ref.target, context: ref.targetContext }, ctx, contexts);
    return (
      sys.tenancy !== undefined && target !== undefined && ownedByTenant(target.agg, target.home)
    );
  };
  const seen = new Set<string>();
  const report = (
    ctx: BoundedContextIR,
    agg: Pick<AggregateIR, "name" | "origin">,
    ref: ScopedReferenceTarget,
    deployable?: string,
    severityOverride?: "error" | "warning",
    kind: "aggregate" | "workflow" | "projection" = "aggregate",
  ): void => {
    const where = `${ctx.name}/${kind} ${agg.name}.${ref.part ? `${ref.part}.` : ""}${referencePath(ref)}`;
    if (seen.has(where)) return;
    seen.add(where);
    const owner = ref.part ?? agg.name;
    const targetContext = ref.targetContext ?? ctx.name;
    const tenantScoped = isTenantScoped(ctx, ref);
    diags.push({
      severity: severityOverride ?? severity,
      code: "loom.tenancy-ref-unresolvable",
      message: tenantScoped
        ? diagMessage("loom.tenancy-ref-unresolvable", {
            owner,
            field: referencePath(ref),
            target: ref.target,
            context: ctx.name,
            targetContext,
          })
        : diagMessage("loom.tenancy-ref-unresolvable#unreachable", {
            owner,
            field: referencePath(ref),
            target: ref.target,
            context: ctx.name,
            targetContext,
            deployable,
          }),
      source: where,
      ...(agg.origin ? { origin: agg.origin } : {}),
    });
  };
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      for (const ref of scopedReferences(agg, ctx)) {
        // A part's `X id` of its own aggregate is local too.
        if (
          !ref.unchecked ||
          !(
            aggregateAt({ name: ref.target, context: ref.targetContext }, ctx, contexts)?.home ===
              ctx || agg.parts.some((p) => p.name === ref.target)
          )
        )
          continue;
        diags.push({
          severity: "warning",
          code: "loom.unchecked-same-context",
          message: diagMessage("loom.unchecked-same-context", {
            owner: ref.part ?? agg.name,
            field: referencePath(ref),
            target: ref.target,
          }),
          source: `${ctx.name}/aggregate ${agg.name}.${ref.part ? `${ref.part}.` : ""}${referencePath(ref)}`,
          ...(agg.origin ? { origin: agg.origin } : {}),
        });
      }
    }
  }
  for (const ctx of contexts) {
    const hosts = sys.deployables.filter(
      (d) => d.targetName === undefined && d.contextNames.includes(ctx.name),
    );
    const live = hosts.filter((d) => factsFor(d.platform)?.frozen === false);
    for (const agg of ctx.aggregates) {
      // The context's own reach: what a frozen backend, or no backend, checks.
      if (sys.tenancy && (live.length === 0 || live.length < hosts.length)) {
        for (const ref of scopedReferences(agg, ctx, (r) => aggregateAt(r, ctx, contexts))) {
          if (ref.scope === "unresolvable") report(ctx, agg, ref);
        }
      }
      for (const dep of live) {
        for (const ref of foreignReferences(agg, ctx, contexts, { sys, dep })) {
          if (ref.reach !== "unreachable") continue;
          const tenantScoped = isTenantScoped(ctx, ref);
          // `X id` is a guarantee only where the save can read the row: a
          // reference no live deployable can check is an error under every
          // enforcement, unless the field says `unchecked`.
          report(ctx, agg, ref, dep.name, tenantScoped ? undefined : "error");
        }
      }
    }
  }
  // A workflow's state row, a stored event and a folded row ask for the rows of a
  // tenant-scoped or level-narrowed target only, so only those are reported.
  for (const ctx of contexts) {
    for (const dep of sys.deployables) {
      if (dep.targetName !== undefined || !dep.contextNames.includes(ctx.name)) continue;
      if (factsFor(dep.platform)?.frozen !== false) continue;
      for (const r of unreachableStateReferences(ctx, contexts, { sys, dep })) {
        const part = r.holder === r.owner.name ? undefined : r.holder;
        const ref = {
          ...(part ? { part } : {}),
          path: r.path,
          target: r.target,
          targetContext: r.targetContext,
        };
        report(
          ctx,
          { name: r.owner.name },
          ref,
          dep.name,
          isTenantScoped(ctx, ref) ? undefined : "error",
          r.owner.kind,
        );
      }
    }
  }
  validateForeignKeyCycles(sys, contexts, diags);
}

/** Two contexts whose references hold a foreign key into each other: each
 *  context's chain applies whole, so neither can create its tables first.  One
 *  side has to say `unchecked` (no key, no probe). */
function validateForeignKeyCycles(
  sys: DeclaredSystemIR,
  contexts: readonly BoundedContextIR[],
  diags: LoomDiagnostic[],
): void {
  const reported = new Set<string>();
  for (const dep of sys.deployables) {
    if (dep.targetName !== undefined || factsFor(dep.platform)?.frozen !== false) continue;
    // holder context -> producer context -> the first field that holds the key
    const edges = new Map<string, Map<string, string>>();
    for (const ctx of contexts) {
      if (!dep.contextNames.includes(ctx.name)) continue;
      for (const agg of ctx.aggregates) {
        for (const ref of crossContextForeignKeys(agg, ctx, contexts, {
          sys,
          dep,
          frozen: false,
        })) {
          const out = edges.get(ctx.name) ?? new Map<string, string>();
          if (!out.has(ref.context)) {
            out.set(
              ref.context,
              `${agg.name}.${ref.part ? `${ref.part}.` : ""}${referencePath(ref)}`,
            );
          }
          edges.set(ctx.name, out);
        }
      }
    }
    for (const [from, tos] of edges) {
      for (const [to, field] of tos) {
        const back = edges.get(to)?.get(from);
        if (back === undefined || from >= to) continue;
        const key = `${from}|${to}`;
        if (reported.has(key)) continue;
        reported.add(key);
        diags.push({
          severity: "error",
          code: "loom.migration-fk-cycle",
          message: diagMessage("loom.migration-fk-cycle", { first: from, second: to, field, back }),
          source: `${from}/${field}`,
        });
      }
    }
  }
}
