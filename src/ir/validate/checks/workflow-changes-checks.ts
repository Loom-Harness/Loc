// ---------------------------------------------------------------------------
// A workflow changes aggregates only through commands.
//
//   loom.workflow-changes-aggregate   a workflow `create` or `on` body creates,
//                                     calls an operation on, or removes an
//                                     aggregate itself, instead of sending the
//                                     command whose handler does.
//
// The body reads aggregates freely, keeps its own state and emits.  The change
// is the handler's: there it runs behind the operation's gates, in the block's
// transaction, and every path to the aggregate is one of its commands.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { EffectIR } from "../../types/effect-ir.js";
import type { BoundedContextIR } from "../../types/loom-ir.js";
import { type Body, eachContextBody } from "../../util/bodies.js";
import { aggregateOpResolver } from "../../util/domain-service-tier.js";
import { bodyEffects } from "../../util/effects.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The change `e` makes to an aggregate, as the author wrote it, or undefined
 *  when it makes none. */
function changeOf(e: EffectIR): string | undefined {
  if (e.kind === "create") return `${e.aggName}.create(…)`;
  if (e.kind === "delete") return `${e.aggName}.remove(…)`;
  if (e.kind === "mutate" && e.target.kind === "aggregate")
    return `${e.target.name ?? e.target.aggName}.${e.target.op}(…)`;
  return undefined;
}

/** A workflow body as its author wrote its head. */
function bodyName(b: Body): string | undefined {
  if (b.kind === "workflow-create") return b.decl.name ? `create ${b.decl.name}` : "create";
  return b.kind === "workflow-reactor" ? `on(${b.decl.event})` : undefined;
}

export function validateWorkflowChanges(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const resolveAggOp = aggregateOpResolver(ctx);
  eachContextBody(ctx, {}, (b) => {
    const wf = b.workflow;
    const body = bodyName(b);
    if (!wf || !body || b.form !== "workflow") return;
    for (const top of b.stmts) {
      walkWorkflowStmtsDeep(top, (st) => {
        // An `as tenant` block shares its body's scope; the walk visits that
        // body's statements itself.
        if (st.kind === "with-user" || st.kind === "with-tenant") return;
        for (const e of bodyEffects({ statements: [st], savesAtExit: [] }, resolveAggOp)) {
          // A nested body's effects belong to its own statements.
          if (e.scope.length > 0) continue;
          // A name that is no operation of the aggregate, or a call on the
          // aggregate's own name (`Item.get(k)`), changes nothing and is refused
          // for what it is.  Another context's aggregate is not judged here.
          if (e.kind === "mutate" && e.target.kind === "aggregate") {
            const { name, aggName, op } = e.target;
            const own = ctx.aggregates.some((a) => a.name === aggName);
            if (own && !resolveAggOp(aggName, op)) continue;
            if (ctx.repositories.some((r) => r.name === name)) continue;
          }
          const change = changeOf(e);
          if (!change) continue;
          diags.push({
            severity: "error",
            code: "loom.workflow-changes-aggregate",
            message: diagMessage("loom.workflow-changes-aggregate", {
              workflow: wf.name,
              body,
              change,
            }),
            source: `${ctx.name}/${wf.name}`,
            origin: st.origin ?? wf.origin,
          });
        }
      });
    }
  });
}
