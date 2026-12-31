// Where a `sensitive(…)` value is stored without its tag.
//
// The tag follows a copied value: a field that takes a tagged value, or one
// computed from it, declares every tag the value has.  Each rule about tagged
// data (who a read serves it to, what a log prints, what a disclosure entry
// names) reads the declaration, so a copy without the tag would leave all of
// them.  A target that declares the tag falls under those rules itself.
//
// The value is followed as a hidden one is (`mask-flow.ts`): through a `let`, a
// function, an operation, and the fields of a command into the body that handles
// it.  Only what the written value was computed from counts, a comparison and a
// choice between two values included: not the `if` around the write, nor the key a
// row was found by, which a hidden value would carry too.  How many rows a test of one
// picks, or whether there is any, is computed from it, wherever the rows are.  A value object's tagged field keeps the tag wherever the
// value object goes.  What leaves the model (a resource, a port,
// another system's api) is stored in no field and is not judged here, and
// neither is an answer (`sensitive-values.ts`).  `exposed(…)` accepts one store.

import {
  type AnsweringUnit,
  followSent,
  followStores,
  joinSent,
  type Label,
  type SentValue,
} from "../enrich/mask-flow.js";
import { rowsRead } from "../enrich/mask-gates.js";
import { projectionReads } from "../enrich/projection-read-masks.js";
import type {
  BoundedContextIR,
  ExprIR,
  FieldIR,
  LoomModel,
  ProjectionIR,
} from "../types/loom-ir.js";
import type { OriginRef } from "../types/origin.js";
import { selectedValue } from "../types/projection.js";
import { type Hides, type MaskScope, maskScope } from "./mask-scope.js";
import { type Exposure, everyContext, followedStores, migrationCopiesOf } from "./mask-stores.js";
import { recordsRows } from "./snapshot.js";

/** One tagged value stored in a field that lacks a tag of it. */
export interface UntaggedCopy {
  /** The body that writes it, the projection or the migration. */
  readonly unit: string;
  /** `<Entity>.<member>` of the tagged field. */
  readonly via: string;
  /** `<Entity>.<field>` that takes it. */
  readonly target: string;
  /** Every tag the field needs: the ones it has and the ones it lacks. */
  readonly tags: readonly string[];
  readonly field: FieldIR;
  /** The target is a column computed over the rows a test of `via` picks. */
  readonly counts?: true;
  readonly origin?: OriginRef;
}

const tagsOf = (f: FieldIR | undefined): readonly string[] => f?.sensitivity ?? [];

/** A tagged field hides under its tags: the predicate names them, and no caller is
 *  asked for it. */
const followTags: Hides = (f) =>
  tagsOf(f).length > 0
    ? { kind: "literal", lit: "string", value: JSON.stringify(tagsOf(f)) }
    : undefined;

/** The tags `followTags` wrote into the predicate of a label's entry, or several
 *  declarations of one name joined there. */
function tagsIn(pred: ExprIR): string[] {
  if (pred.kind === "binary") return [...tagsIn(pred.left), ...tagsIn(pred.right)];
  return pred.kind === "literal" ? (JSON.parse(pred.value) as string[]) : [];
}

const lacks = (field: FieldIR, pred: ExprIR): boolean =>
  tagsIn(pred).some((t) => !tagsOf(field).includes(t));

const scopeOf = (ctx: BoundedContextIR, contexts: readonly BoundedContextIR[]): MaskScope =>
  maskScope(ctx, contexts, {
    forOthers: true,
    records: true,
    valuesOnly: true,
    rowsRead,
    hides: followTags,
    keptBy: (field, l) => [...l.values()].every((m) => !lacks(field, m.unless)),
  });

type Followed = ReturnType<typeof followedStores>["stores"][number];

/** A record some body sends, with what its fields carry by then. */
interface Sent {
  readonly context: string;
  readonly record: string;
  readonly unit: AnsweringUnit;
  readonly scope: MaskScope;
  readonly fields: Map<string, SentValue>;
}

/** Every store of a tagged value in `contexts`, and in the bodies that handle a
 *  record it was sent in.  A handler sends on, so it is read until nothing new
 *  arrives anywhere. */
function storesOf(contexts: readonly BoundedContextIR[]): {
  stores: (Followed & { scope: MaskScope; ctx: string })[];
  waived: ReadonlyMap<ExprIR, readonly string[]>;
} {
  const waived = new Map<ExprIR, readonly string[]>();
  const accept = (e: ExprIR, l: Label): void => {
    if (l.size > 0) waived.set(e, [...new Set([...(waived.get(e) ?? []), ...l.keys()])]);
  };
  const stores: (Followed & { scope: MaskScope; ctx: string })[] = [];
  const sent = new Map<string, Sent>();
  const due = new Set<string>();
  const note = (scope: MaskScope, ctx: string, found: Followed): void => {
    const { store } = found;
    if (store.exit !== "send" || store.context === undefined || store.field === undefined) {
      stores.push({ ...found, scope, ctx });
      return;
    }
    const key = `${store.context}.${store.owner}`;
    let to = sent.get(key);
    if (!to) {
      const handler = scope.handlerOf(store.context, store.owner, true);
      if (!handler) return;
      to = {
        context: store.context,
        record: store.owner,
        unit: handler.unit,
        scope: handler.scope as MaskScope,
        fields: new Map(),
      };
      sent.set(key, to);
    }
    const value = joinSent(to.fields.get(store.field), store.sent ?? { own: store.carried });
    if (value === undefined) return;
    to.fields.set(store.field, value);
    due.add(key);
  };
  for (const ctx of contexts) {
    const scope = scopeOf(ctx, contexts);
    const followed = followedStores(ctx, scope);
    for (const [e, l] of followed.waived) accept(e, l);
    for (const s of followed.stores) note(scope, ctx.name, s);
  }
  while (due.size > 0) {
    const [key] = due;
    due.delete(key!);
    const { context, record, unit, scope, fields } = sent.get(key!)!;
    followSent(unit, fields, scope, {
      store: (store) => note(scope, context, { store, unit: record }),
      accept,
    });
  }
  return { stores, waived };
}

export interface UntaggedCopies {
  /** By the context whose body writes it. */
  readonly found: readonly (UntaggedCopy & { readonly ctx: string })[];
  readonly waived: ReadonlyMap<ExprIR, readonly string[]>;
}

/** The answer of a system's contexts, by the first of them. */
const known = new WeakMap<BoundedContextIR, { of: number; answer: UntaggedCopies }>();

/** Every such copy a body or a query-time projection of `contexts` makes, and each
 *  `exposed(…)` that accepts one. */
export function untaggedCopies(contexts: readonly BoundedContextIR[]): UntaggedCopies {
  const [first] = contexts;
  const seen = first && known.get(first);
  if (seen?.of === contexts.length) return seen.answer;
  const answer = declaresATag(contexts) ? copiesOf(contexts) : { found: [], waived: new Map() };
  if (first) known.set(first, { of: contexts.length, answer });
  return answer;
}

const declaresATag = (contexts: readonly BoundedContextIR[]): boolean =>
  contexts.some((c) =>
    [
      ...c.aggregates.flatMap((a) => [a, ...a.parts]),
      ...c.valueObjects,
      ...c.events,
      ...c.payloads,
      ...c.projections.map((p) => ({ fields: p.stateFields })),
      ...c.workflows.map((w) => ({ fields: w.stateFields ?? [] })),
    ].some((h) => h.fields.some((f) => tagsOf(f).length > 0)),
  );

function copiesOf(contexts: readonly BoundedContextIR[]): UntaggedCopies {
  const { stores, waived: accepted } = storesOf(contexts);
  const waived = new Map(accepted);
  // One value may carry several tagged fields: the store is told of once, with every tag.
  const out = new Map<string, UntaggedCopy & { ctx: string }>();
  const add = (c: UntaggedCopy & { ctx: string }): void => {
    const key = `${c.ctx} ${c.unit}>${c.target}`;
    const seen = out.get(key);
    out.set(key, seen ? { ...seen, tags: [...new Set([...seen.tags, ...c.tags])] } : c);
  };
  for (const { store, unit, scope, ctx } of stores) {
    if (store.field === undefined) continue;
    if (store.snapshot && recordsRows(store.owner, store.field)) continue;
    const field = scope.fieldOf(store.owner, store.field);
    if (!field) continue;
    for (const [via, { unless }] of store.carried) {
      if (!lacks(field, unless)) continue;
      const target = `${store.owner}.${store.field}`;
      const tags = [...new Set([...tagsOf(field), ...tagsIn(unless)])];
      // What a new row is given is told of where it is made, not where its `create` puts it.
      const at = store.fresh ? unit : (store.at ?? unit);
      add({ ctx, unit: at, via, target, tags, field });
    }
  }
  const accept = (e: ExprIR, members: Iterable<string>): void => {
    waived.set(e, [...new Set([...(waived.get(e) ?? []), ...members])]);
  };
  for (const host of contexts)
    for (const p of host.projections)
      for (const c of columnCopies(p, host, contexts, accept)) add({ ...c, ctx: host.name });
  return { found: [...out.values()], waived };
}

/** The columns of the query-time projection `p` that lack a tag of what they select. */
function columnCopies(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  accept: (e: ExprIR, members: Iterable<string>) => void,
): UntaggedCopy[] {
  const read = projectionReads(p, host, contexts, followTags, { valuesOnly: true });
  return (p.query?.selects ?? []).flatMap((s) => {
    const field = p.stateFields.find((f) => f.name === s.field);
    if (!field) return [];
    const accepted = (x: ExprIR, l: Label): void => accept(x, l.keys());
    const copiesIn = (e: ExprIR, how: Pick<UntaggedCopy, "counts">): UntaggedCopy[] =>
      [...read(e, accepted)]
        .filter(([, m]) => lacks(field, m.unless))
        .map(([via, m]) => ({
          unit: p.name,
          via,
          target: `${p.name}.${field.name}`,
          tags: [...new Set([...tagsOf(field), ...tagsIn(m.unless)])],
          field,
          ...how,
        }));
    // What is counted over the rows the filter picks answers it.
    const { filter } = p.query ?? {};
    return [
      ...copiesIn(selectedValue(s), {}),
      ...(s.aggregate && filter ? copiesIn(filter, { counts: true }) : []),
    ];
  });
}

/** The same for what a `migration` block writes. */
export function untaggedMigrationCopies(loom: LoomModel): {
  found: UntaggedCopy[];
  exposures: Exposure[];
} {
  const contexts = everyContext(loom);
  const found: UntaggedCopy[] = [];
  const exposures = new Map<ExprIR, Exposure>();
  if (!declaresATag(contexts)) return { found, exposures: [] };
  for (const { source, from, to, value } of migrationCopiesOf(loom, contexts)) {
    const field = scopeOf(to.ctx, contexts).fieldOf(to.owner, to.field);
    const carried = followStores({ expr: value }, from.owner, scopeOf(from.ctx, contexts), {
      store: () => {},
      accept: (e, l) => {
        if (l.size > 0)
          exposures.set(e, {
            source,
            waives: [...l.keys()],
            rows: [],
            asked: false,
            chosen: [],
            ...(e.origin ? { origin: e.origin } : {}),
          });
      },
    });
    if (!field) continue;
    for (const [via, { unless }] of carried)
      if (lacks(field, unless))
        found.push({
          unit: source,
          via,
          target: `${to.owner}.${to.field}`,
          tags: [...new Set([...tagsOf(field), ...tagsIn(unless)])],
          field,
        });
  }
  return { found, exposures: [...exposures.values()] };
}
