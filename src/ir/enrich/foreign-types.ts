// The declarations of other contexts a context reaches by reference.
//
// A type of another context is legal wherever one of the context's own is, but
// its declaration stays where it is declared.  An emitter that writes a copy of
// each type a file names (a DTO, a schema, a column list) therefore needs more
// than the context's own lists.  This derives exactly what the context's
// references reach, each found in the context its reference names
// (`homeOf`) and grouped by it, so a namesake in a third context never answers.
// `src/ir/util/reachable-types.ts` is the reader.

import type {
  EnrichedBoundedContextIR,
  EnrichedForeignTypesIR,
  FromContext,
} from "../types/loom-ir.js";
import { homeOf } from "../util/home-of.js";

/** `contexts`, each with the foreign declarations it reaches. */
export function withForeignTypes(contexts: EnrichedBoundedContextIR[]): EnrichedBoundedContextIR[] {
  return contexts.map((ctx) => {
    const { foreignTypes: _previous, ...own } = ctx;
    const foreignTypes = reachedFrom(own, contexts);
    return foreignTypes.length > 0 ? { ...own, foreignTypes } : own;
  });
}

type Declaration = object & { readonly name: string };

function reachedFrom(
  ctx: EnrichedBoundedContextIR,
  contexts: readonly EnrichedBoundedContextIR[],
): EnrichedForeignTypesIR[] {
  const reached = new Set<Declaration>();
  const visit = (node: unknown, home: EnrichedBoundedContextIR): void => {
    if (Array.isArray(node)) {
      for (const x of node) visit(x, home);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const ref = node as FromContext & { kind?: unknown; name?: unknown };
    if (typeof ref.name === "string" && isTypeKind(ref.kind)) {
      const declaredIn = homeOf(ref, home, contexts);
      if (declaredIn && declaredIn !== ctx) enter(ref.name, declaredIn);
    }
    for (const [key, value] of Object.entries(node)) if (key !== "origin") visit(value, home);
  };
  const enter = (name: string, home: EnrichedBoundedContextIR): void => {
    const found = declarationsOf(home).find((d) => d.name === name);
    if (!found || reached.has(found)) return;
    reached.add(found);
    visit(found, home);
  };
  visit(ctx, ctx);
  for (const s of [
    ctx.projections.flatMap((p) => p.handlers),
    ctx.workflows.flatMap((w) => w.subscriptions ?? []),
  ].flat()) {
    const home = homeOf({ context: s.eventContext }, ctx, contexts);
    if (home && home !== ctx) enter(s.event, home);
  }
  // A root or built-in declaration is folded into every context that reads it.  A
  // context's own namesake is another declaration (`src/ir/plan/shared-names.ts`).
  const folded = new Set(
    [...ctx.valueObjects, ...ctx.enums]
      .filter((d) => d.systemLevel || d.builtin)
      .map((d) => d.name),
  );
  const of = <T extends Declaration>(all: readonly T[]): T[] =>
    all.filter((d) => reached.has(d) && !folded.has(d.name));
  return contexts
    .filter((c) => c !== ctx)
    .map((c) => ({
      context: c.name,
      valueObjects: of(c.valueObjects),
      enums: of(c.enums),
      events: of(c.events),
    }))
    .filter((f) => f.valueObjects.length + f.enums.length + f.events.length > 0);
}

const isTypeKind = (kind: unknown): boolean =>
  kind === "enum" || kind === "valueobject" || kind === "entity";

function declarationsOf(ctx: EnrichedBoundedContextIR): readonly Declaration[] {
  return [
    ...ctx.valueObjects,
    ...ctx.enums,
    ...ctx.events,
    ...ctx.payloads,
    ...ctx.aggregates,
    ...ctx.aggregates.flatMap((a) => a.parts),
    ...ctx.projections,
    ...ctx.workflows,
  ];
}
