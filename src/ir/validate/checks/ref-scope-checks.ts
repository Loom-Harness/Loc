// Write-time reference admission (docs/tenancy.md → "Reference admission").
//
// A persisted `X id` whose target is `tenantOwned` resolves under the target's
// read scope before the write; the plan (`src/ir/plan/ref-scope.ts`) decides
// the scope.  A reference into another context is checked on save when the
// deployable hosts the producer's context on the writer's storage
// (`foreignReferences`); one it cannot reach is stored unchecked.  That is
// reported here rather than left silent:
//
//   - a tenant-scoped target: an error under `enforcement: denyByDefault`, a
//     warning under `opt`;
//   - any other target: an error (`#unreachable`, naming the fixes).
//
// A frozen backend does not render the foreign check, so for a context it
// hosts — and for a context no backend hosts — only the context's own tables
// are reachable, as the plan's `scopedReferences` reads them.

import { diagMessage } from "../../../diagnostics/messages.js";
import { factsFor } from "../../../platform/metadata.js";
import { foreignReferences, scopedReferences } from "../../plan/ref-scope.js";
import type { AggregateIR, BoundedContextIR, SystemIR } from "../../types/loom-ir.js";
import { hasTenantOwned } from "../../util/tenant-stance.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateRefScopes(sys: SystemIR, diags: LoomDiagnostic[]): void {
  // Under `enforcement: denyByDefault` an unchecked write is a hole in the
  // posture the model asked for, so it does not compile; under `opt` it is
  // reported and the model compiles.
  const strict = sys.auth?.enforcement === "denyByDefault";
  const severity = strict ? "error" : "warning";
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  const all = new Map<string, AggregateIR>();
  const home = new Map<string, string>();
  for (const ctx of contexts) {
    for (const a of ctx.aggregates) {
      all.set(a.name, a);
      home.set(a.name, ctx.name);
    }
  }
  const seen = new Set<string>();
  const report = (
    ctx: BoundedContextIR,
    agg: AggregateIR,
    ref: { part?: string; field: string; target: string },
    deployable?: string,
    severityOverride?: "error" | "warning",
  ): void => {
    const where = `${ctx.name}/aggregate ${agg.name}.${ref.part ? `${ref.part}.` : ""}${ref.field}`;
    if (seen.has(where)) return;
    seen.add(where);
    const owner = ref.part ?? agg.name;
    const targetContext = home.get(ref.target) ?? "?";
    const tenantScoped = sys.tenancy !== undefined && hasTenantOwned(all.get(ref.target)!);
    diags.push({
      severity: severityOverride ?? severity,
      code: "loom.tenancy-ref-unresolvable",
      message: tenantScoped
        ? diagMessage("loom.tenancy-ref-unresolvable", {
            owner,
            field: ref.field,
            target: ref.target,
            context: ctx.name,
            targetContext,
          })
        : diagMessage("loom.tenancy-ref-unresolvable#unreachable", {
            owner,
            field: ref.field,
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
      for (const ref of scopedReferences(agg, ctx.aggregates)) {
        // A part's `X id` of its own aggregate is local too.
        if (
          !ref.unchecked ||
          !(home.get(ref.target) === ctx.name || agg.parts.some((p) => p.name === ref.target))
        )
          continue;
        diags.push({
          severity: "warning",
          code: "loom.unchecked-same-context",
          message: diagMessage("loom.unchecked-same-context", {
            owner: ref.part ?? agg.name,
            field: ref.field,
            target: ref.target,
          }),
          source: `${ctx.name}/aggregate ${agg.name}.${ref.part ? `${ref.part}.` : ""}${ref.field}`,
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
        for (const ref of scopedReferences(agg, ctx.aggregates, (n) => all.get(n))) {
          if (ref.scope === "unresolvable") report(ctx, agg, ref);
        }
      }
      for (const dep of live) {
        for (const ref of foreignReferences(agg, ctx, contexts, { sys, dep })) {
          if (ref.reach !== "unreachable") continue;
          const tenantScoped = sys.tenancy !== undefined && hasTenantOwned(all.get(ref.target)!);
          // A reference no live deployable can check is an error for every
          // target: `X id` is a guarantee only where the save can read the row.
          if (tenantScoped) report(ctx, agg, ref, dep.name);
          else report(ctx, agg, ref, dep.name, "error");
        }
      }
    }
  }
}
