// What a read serves of a value computed from a protected `sensitive(…)` field.
//
// A served tagged field says who reads it (`loom.sensitive-served-unmasked`).
// One that is `internal` is protected by not being served, and that protection
// stands on the field alone: a `derived` computed from it is another member of
// the row.  A computed value follows the sensitivity of what it reads, so it
// needs a protection of its own: a mask, or not being served.
//
// A `mask unless` needs no rule here, since a value computed from the field
// carries the mask (`mask-flow.ts`), and neither does a `secret`, which nothing
// may disclose.  Only what is served counts: a predicate may compare the field,
// and a resource or a port may take its value.  A field that takes it has to
// declare the tag (`sensitive-copies.ts`), and is then judged as any tagged one.
//
// How a value carries the field is the label flow's.

import { NOBODY } from "../enrich/mask-flow.js";
import { NO_MEMBERS, type Source } from "../enrich/projection-read-masks.js";
import type { BoundedContextIR, ExprIR, FieldIR, ProjectionIR, TypeIR } from "../types/loom-ir.js";
import { fieldMask } from "../util/mask-of.js";
import { projectionSourceContext } from "../util/projection-source.js";
import { isNeverRead } from "../util/wire-access.js";
import { gatheredRead } from "./gathered-read.js";
import { labelledAnswers, servedDerivedFrom } from "./mask-answers.js";
import { type Hides, maskScope } from "./mask-scope.js";
import { followedStores } from "./mask-stores.js";
import { servedRows } from "./served-rows.js";

/** One served value computed from a tagged field no read serves. */
export interface SensitiveValue {
  /** The derived member, or the body that answers. */
  readonly unit: string;
  /** `<Entity>.<member>` of the tagged field. */
  readonly via: string;
  readonly exit: "derived" | "result" | "echoed";
}

const isTagged = (f: FieldIR): boolean => (f.sensitivity?.length ?? 0) > 0;

const valueObjectOf = (t: TypeIR): string | undefined =>
  t.kind === "optional"
    ? valueObjectOf(t.inner)
    : t.kind === "array"
      ? valueObjectOf(t.element)
      : t.kind === "valueobject"
        ? t.name
        : undefined;

/** Hides each tagged field that is protected by not being served: an `internal`
 *  one, and one inside a value object that only `internal` or `secret` fields
 *  hold.  Undefined when the contexts declare none. */
function hidesUnserved(contexts: readonly BoundedContextIR[]): Hides | undefined {
  const holders = contexts.flatMap((c) => [
    ...c.aggregates.flatMap((a) => [a, ...a.parts]),
    ...c.events,
    ...c.projections.map((p) => ({ fields: p.stateFields })),
    ...c.workflows.map((w) => ({ fields: w.stateFields ?? [] })),
  ]);
  const values = contexts.flatMap((c) => c.valueObjects);
  const fields = [...holders, ...values].flatMap((h) => h.fields);
  const unserved = new Set<FieldIR>(
    fields.filter((f) => isTagged(f) && f.access === "internal" && !fieldMask(f)),
  );
  for (const vo of values) {
    const held = fields.filter((f) => valueObjectOf(f.type) === vo.name);
    if (held.length === 0 || !held.every(isNeverRead)) continue;
    for (const f of vo.fields) if (isTagged(f) && f.access !== "secret") unserved.add(f);
  }
  return unserved.size === 0 ? undefined : (f) => (unserved.has(f) ? NOBODY : undefined);
}

/** Every such value `ctx` serves, and the `exposed(…)`s that accept one. */
export function sensitiveValues(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): { found: SensitiveValue[]; waived: ReadonlyMap<ExprIR, readonly string[]> } {
  const waived = new Map<ExprIR, readonly string[]>();
  const hides = hidesUnserved(contexts);
  if (!hides) return { found: [], waived };
  const scope = maskScope(ctx, contexts, { hides });
  const masks = maskScope(ctx, contexts);
  const found: SensitiveValue[] = [];

  for (const { owner, derived, via } of servedDerivedFrom(ctx, scope)) {
    // A mask it takes from another field it reads says who reads it.
    if (masks.memberLabel(owner, derived).size > 0) continue;
    // The value object is served nowhere, and its `derived` with it.
    if (ctx.valueObjects.some((v) => v.name === owner) && !servesValueObject(ctx, contexts, owner))
      continue;
    found.push({ unit: `${owner}.${derived}`, via, exit: "derived" });
  }
  for (const { unit, via, exit } of labelledAnswers(ctx, scope)) found.push({ unit, via, exit });
  // An `exposed(…)` in a body accepts what the body answers.
  const { waived: accepted } = followedStores(
    ctx,
    maskScope(ctx, contexts, { forOthers: true, hides }),
  );
  for (const [e, label] of accepted) if (label.size > 0) waived.set(e, [...label.keys()]);
  const once = new Map(found.map((v) => [`${v.exit} ${v.unit}<${v.via}`, v]));
  return { found: [...once.values()], waived };
}

/** Whether a served field holds the value object `name`. */
const servesValueObject = (
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  name: string,
): boolean =>
  [ctx, ...contexts].some((c) =>
    servedRows(c, contexts)
      .flatMap((r) => [r, ...(r.parts ?? [])])
      .some((r) => r.fields.some((f) => !isNeverRead(f) && valueObjectOf(f.type) === name)),
  );

/** The rows a query-time projection reads its columns off, for the label flow: each
 *  with the value objects it may hold, which are read like parts. */
export function projectionSources(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): { name: string; rows: Source }[] {
  const held = contexts.flatMap((c) =>
    c.valueObjects.map((v) => ({ ...v, parentName: v.name, contains: [], operations: [] })),
  );
  const home = projectionSourceContext(p, host, contexts);
  const fold = home?.projections.find((x) => x.name === p.query?.source);
  const flow = host.workflows.find((w) => w.name === p.query?.source);
  const sources: { name: string; rows: Source }[] = [
    ...(p.query?.sourceKind === "projection" && fold
      ? [{ name: fold.name, rows: { ...NO_MEMBERS, fields: fold.stateFields } }]
      : []),
    ...(p.query?.sourceKind === "workflow" && flow
      ? [{ name: flow.name, rows: { ...NO_MEMBERS, fields: flow.stateFields ?? [] } }]
      : []),
    // A joined row's members are read off its type, never as the source's own.
    ...gatheredRead(p, host, { contexts }).map(({ role, aggregate: a }) => ({
      name: a.name,
      rows:
        role === "from" ? a : { ...NO_MEMBERS, parts: [{ ...a, parentName: a.name }, ...a.parts] },
    })),
  ];
  return sources.map(({ name, rows }) => ({
    name,
    rows: { ...rows, parts: [...(rows.parts ?? []), ...held] },
  }));
}
