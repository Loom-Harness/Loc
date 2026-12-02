// Phase ⑥ — a built-in aggregate exists only where a live backend serves it.
//
// The built-in libraries (`src/language/builtin-libraries.ts`) answer a
// built-in's names for every context that uses its feature, so the lowering
// emits the built-in into that context's IR.  Only a live backend renders a
// built-in (the frozen ones take no new rendering), so a context hosted by no
// live backend — a frozen one, or none at all — keeps none of it: not the
// aggregate, not its repository, not its response record.  A model that USES
// a built-in on a frozen backend is refused in phase ⑦
// (`loom.target-frozen-unsupported`), so dropping it here never hides a use.

import { factsFor } from "../../platform/metadata.js";
import { builtinAggregate } from "../../util/builtin-aggregates.js";
import type { BoundedContextIR, SystemIR } from "../types/loom-ir.js";

/** The contexts some live backend deployable of `sys` hosts. */
export function liveHostedContexts(sys: Pick<SystemIR, "deployables">): Set<string> {
  const out = new Set<string>();
  for (const d of sys.deployables) {
    const facts = factsFor(d.platform);
    if (!facts || facts.frozen) continue;
    for (const name of d.contextNames) out.add(name);
  }
  return out;
}

/** `ctx` without its built-in declarations unless `live`. */
export function withBuiltinsWhereLive<C extends BoundedContextIR>(ctx: C, live: boolean): C {
  if (live) return ctx;
  const builtins = ctx.aggregates.filter((a) => a.builtin).map((a) => a.name);
  if (builtins.length === 0) return ctx;
  const responses = new Set(builtins.map((n) => builtinAggregate(n)?.response));
  return {
    ...ctx,
    aggregates: ctx.aggregates.filter((a) => !a.builtin),
    repositories: ctx.repositories.filter((r) => !builtins.includes(r.aggregateName)),
    payloads: ctx.payloads.filter((p) => !(p.kind === "response" && responses.has(p.name))),
  };
}
