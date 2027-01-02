// `loom.projection-skips-read-gate` — a projection route is a read of its
// sources, and `policy { read X requires … }` says who may read X.
//
// A source of a SIBLING context carries its producer's gate into the read
// (`producerReadContract`).  A source of the projection's own context is read
// under the projection's own `requires`, so one that declares none would serve
// the rows to every caller the policy refuses.  It is refused here under every
// `enforcement`: the author repeats the gate on the header, or writes
// `requires true` to publish the projection on purpose.
//
// A projection over another projection, or over a workflow's instances, reads
// that one's rows, and no producer gate follows such a source, so the source's
// own header `requires` is asked for in the same way, in whichever context it
// lives.
//
// A folded projection reads no aggregate: it keeps what its events carry, which
// the author chose.  Where those events come from read-gated aggregates alone,
// `loom.projection-folds-gated-events` warns that it serves them to everyone.

import { diagMessage } from "../../../diagnostics/messages.js";
import { gatheredRead } from "../../plan/gathered-read.js";
import { gatedRaiser } from "../../plan/row-ruled-events.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  ExprIR,
  PolicyReadGateIR,
  ProjectionIR,
} from "../../types/loom-ir.js";
import { isMaterializedProjection } from "../../types/loom-ir.js";
import { loweredProjectionQuery, loweredWorkflow } from "../../types/lowered.js";
import { homeOf } from "../../util/home-of.js";
import { concretesBelow } from "../../util/inheritance.js";
import { readGateLines } from "../../util/policy-lines.js";
import { projectionSourceContext } from "../../util/projection-source.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** A gate a projection reads past. */
type SkippedReadGate =
  /** The aggregate of a `policy { read … }` line, with its gate as written. */
  | { readonly kind: "aggregate"; readonly name: string; readonly gate: string }
  /** A source that carries its gate on its own header. */
  | { readonly kind: "projection" | "workflow"; readonly name: string };

const admitsAll = (e: ExprIR): boolean =>
  e.kind === "paren" ? admitsAll(e.inner) : e.kind === "literal" && e.value === "true";

/** The first read gate projection `p` of `ctx` reads past, or undefined when it
 *  declares its own `requires` or reads nothing gated. */
export function skippedReadGate(
  p: ProjectionIR,
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): SkippedReadGate | undefined {
  if (!p.query || loweredProjectionQuery(p.query).requires) return undefined;
  for (const s of gatheredRead(p, ctx, { contexts })) {
    if (s.relation !== "own") continue;
    // An abstract base answers every subtype's rows.
    const names = [
      s.aggregate.name,
      ...concretesBelow(s.aggregate.name, ctx.aggregates).map((a) => a.name),
    ];
    const rule = readGateLines(ctx).find((g) => names.includes(g.aggregate) && !admitsAll(g.gate));
    if (rule) return { kind: "aggregate", name: rule.aggregate, gate: gateText(rule.source) };
  }
  const { source, sourceKind } = p.query;
  const home = projectionSourceContext(p, ctx, contexts);
  if (!home || !source || sourceKind === "aggregate") return undefined;
  const query = home.projections.find((x) => x.name === source)?.query;
  const workflow = home.workflows.find((w) => w.name === source);
  const gate =
    sourceKind === "projection"
      ? query && loweredProjectionQuery(query).requires
      : workflow && loweredWorkflow(workflow).instanceReadGate;
  return gate && !admitsAll(gate) ? { kind: sourceKind, name: source } : undefined;
}

/** `read Booking requires <gate>` → `<gate>`. */
const gateText = (rule: string): string => rule.replace(/^[\s\S]*?\brequires\s+/, "").trim();

/** The read gate of the aggregates `p`, a folded projection with no `requires`,
 *  takes every row from. */
function foldedPastGate(
  p: ProjectionIR,
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): PolicyReadGateIR | undefined {
  if (!isMaterializedProjection(p) || (p.query && loweredProjectionQuery(p.query).requires))
    return undefined;
  const gates = p.handlers.map((h) => {
    const home = homeOf({ context: h.eventContext }, ctx, contexts);
    return home && gatedRaiser(h.event, home);
  });
  return gates.every((g) => g !== undefined && !admitsAll(g.gate)) ? gates[0] : undefined;
}

export function validateProjectionReadGates(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  for (const ctx of contexts) {
    for (const p of ctx.projections) {
      const folded = foldedPastGate(p, ctx, contexts);
      if (folded) {
        diags.push({
          severity: "warning",
          code: "loom.projection-folds-gated-events",
          message: diagMessage("loom.projection-folds-gated-events", {
            name: p.name,
            aggregate: folded.aggregate,
            gate: gateText(folded.source),
          }),
          source: `projection/${p.name}`,
          origin: p.origin,
        });
      }
      const skipped = skippedReadGate(p, ctx, contexts);
      if (!skipped) continue;
      diags.push({
        severity: "error",
        code: "loom.projection-skips-read-gate",
        message:
          skipped.kind === "aggregate"
            ? diagMessage("loom.projection-skips-read-gate", {
                name: p.name,
                aggregate: skipped.name,
                gate: skipped.gate,
              })
            : diagMessage("loom.projection-skips-read-gate#gated-source", {
                name: p.name,
                kind: skipped.kind,
                source: skipped.name,
              }),
        source: `projection/${p.name}`,
        origin: p.origin,
      });
    }
  }
}
