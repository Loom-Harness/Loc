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
// and an unserved field, a command, a resource or a port may take its value.
//
// How a value carries the field is the label flow's; the exits are the ones a
// `secret` is followed to.

import { NOBODY } from "../enrich/mask-flow.js";
import { allMaskPredicates } from "../enrich/mask-members.js";
import { labels, NO_MEMBERS, type Source } from "../enrich/projection-read-masks.js";
import type { BoundedContextIR, ExprIR, FieldIR, ProjectionIR, TypeIR } from "../types/loom-ir.js";
import { aggregateArg } from "../types/projection.js";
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
  /** The derived member, the body that answers or writes, or the projection. */
  readonly unit: string;
  /** `<Entity>.<member>` of the tagged field. */
  readonly via: string;
  readonly exit: "derived" | "result" | "echoed" | "column" | "written";
  /** `written`: the served field that takes the value. */
  readonly target?: string;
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
  const accept = (e: ExprIR, members: Iterable<string>): void => {
    waived.set(e, [...new Set([...(waived.get(e) ?? []), ...members])]);
  };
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
  for (const p of ctx.projections)
    for (const via of columnsFrom(p, ctx, contexts, hides, accept))
      found.push({ unit: p.name, via, exit: "column" });

  const { stores, waived: written } = followedStores(
    ctx,
    maskScope(ctx, contexts, { forOthers: true, hides }),
  );
  for (const [e, label] of written) if (label.size > 0) accept(e, label.keys());
  for (const { store, unit } of stores) {
    if (store.snapshot || store.field === undefined) continue;
    const field = scope.fieldOf(store.owner, store.field);
    // The lineage rule refuses what a served `provenanced` field takes.
    if (!field || field.provenanced || isNeverRead(field) || fieldMask(field)) continue;
    if (!servesRow(ctx, contexts, store.owner)) continue;
    const target = `${store.owner}.${store.field}`;
    for (const via of store.carried.keys())
      found.push({ unit: store.at ?? unit, via, exit: "written", target });
  }
  const once = new Map(found.map((v) => [`${v.exit} ${v.unit}>${v.target ?? ""}<${v.via}`, v]));
  return { found: [...once.values()], waived };
}

/** Whether a read or a push shows a row of `owner`. */
const servesRow = (
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  owner: string,
): boolean =>
  [ctx, ...contexts].some((c) =>
    servedRows(c, contexts).some(
      (r) => r.name === owner || (r.parts ?? []).some((p) => p.name === owner),
    ),
  );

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

/** The tagged fields the columns of the query-time projection `p` are computed
 *  from.  Its `where` and its joins compare them and serve nothing. */
function columnsFrom(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  hides: Hides,
  accept: (e: ExprIR, members: Iterable<string>) => void,
): string[] {
  const selects = p.query?.selects;
  if (!selects) return [];
  const exprs = selects.flatMap((s) => aggregateArg(s.aggregate) ?? s.expr ?? []);
  const held = contexts.flatMap((c) =>
    c.valueObjects.map((v) => ({ ...v, parentName: v.name, contains: [], operations: [] })),
  );
  const home = projectionSourceContext(p, host, contexts);
  const fold = home?.projections.find((x) => x.name === p.query?.source);
  const flow = host.workflows.find((w) => w.name === p.query?.source);
  const sources: Source[] = [
    ...(p.query?.sourceKind === "projection" && fold
      ? [{ ...NO_MEMBERS, fields: fold.stateFields }]
      : []),
    ...(p.query?.sourceKind === "workflow" && flow
      ? [{ ...NO_MEMBERS, fields: flow.stateFields ?? [] }]
      : []),
    ...gatheredRead(p, host, { contexts }).map((s) => s.aggregate),
  ];
  const found = sources.flatMap((s) => {
    const src: Source = { ...s, parts: [...(s.parts ?? []), ...held] };
    return [...labels(src, allMaskPredicates(src, hides), exprs, accept).keys()];
  });
  return [...new Set(found)];
}
