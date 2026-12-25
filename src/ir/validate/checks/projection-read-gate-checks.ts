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
// A folded projection reads no aggregate: it keeps what its events carry.

import { diagMessage } from "../../../diagnostics/messages.js";
import { gatheredRead } from "../../plan/gathered-read.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  ExprIR,
  ProjectionIR,
} from "../../types/loom-ir.js";
import { loweredProjectionQuery, loweredWorkflow } from "../../types/lowered.js";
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
      ...ctx.aggregates.filter((a) => a.extendsAggregate === s.aggregate.name).map((a) => a.name),
    ];
    const rule = ctx.policyReadGates.find((g) => names.includes(g.aggregate) && !admitsAll(g.gate));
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

export function validateProjectionReadGates(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  for (const ctx of contexts) {
    for (const p of ctx.projections) {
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
