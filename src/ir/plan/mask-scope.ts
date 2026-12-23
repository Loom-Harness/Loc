// What the names in a context's bodies resolve against, for the label flow
// (`src/ir/enrich/mask-flow.ts`).

import { type BodyScope, entityNameOf, type Label, labelOf } from "../enrich/mask-flow.js";
import type { BoundedContextIR, DerivedIR, ExprIR, FieldIR, FunctionIR } from "../types/loom-ir.js";

/** A record whose fields a body can read or write. */
interface Holder {
  name: string;
  fields: readonly FieldIR[];
  derived?: readonly DerivedIR[];
  functions?: readonly FunctionIR[];
}

const NONE: Label = new Map();

export interface MaskScope extends BodyScope {
  /** The declared field `field` of the entity, event, projection or workflow
   *  `owner`. */
  fieldOf: (owner: string, field: string) => FieldIR | undefined;
}

/** What hides a field: the label a value read from it carries, absent when any
 *  reader of its row may read it. */
type Hides = (f: FieldIR) => ExprIR | undefined;

/** The scope of `ctx`'s bodies.  `forOthers` asks for a value somebody else
 *  reads later: an event's and a projection row's masks count there, where a
 *  row the present caller is answered has them applied already.  `hides` follows
 *  another property than the mask.  `unwaived` reads through `exposed(…)`. */
export function maskScope(
  ctx: BoundedContextIR,
  opts: { forOthers?: true; hides?: Hides; unwaived?: true } = {},
): MaskScope {
  const hides: Hides = opts.hides ?? ((f) => f.maskUnless);
  const aggregates = new Map(ctx.aggregates.map((a) => [a.name, a] as const));
  const parts = ctx.aggregates.flatMap((a) => a.parts);
  const rows: Holder[] = [
    ...ctx.events,
    ...ctx.projections.map((p) => ({ name: p.name, fields: p.stateFields })),
  ];
  const states: Holder[] = ctx.workflows.map((w) => ({
    name: w.name,
    fields: w.stateFields ?? [],
  }));
  const byName = (hs: readonly Holder[]): ReadonlyMap<string, Holder> =>
    new Map([...hs].reverse().map((h) => [h.name, h] as const));
  const entities: readonly Holder[] = [...ctx.aggregates, ...parts];
  const written = byName([...entities, ...rows, ...states]);
  const read = opts.forOthers ? written : byName(entities);
  const errors = new Set(ctx.payloads.filter((p) => p.kind === "error").map((p) => p.name));
  const known = new Map<string, Label>();

  const unwaived = opts.unwaived ? { unwaived: true as const } : {};
  const scope: MaskScope = {
    ...unwaived,
    fieldOf: (owner, field) => written.get(owner)?.fields.find((f) => f.name === field),
    memberLabel(owner, member) {
      const holder = owner === undefined ? undefined : read.get(owner);
      if (!holder) return NONE;
      const key = `${holder.name}.${member}`;
      const seen = known.get(key);
      if (seen) return seen;
      // A `derived` that reaches itself adds nothing the first visit misses.
      known.set(key, NONE);
      const field = holder.fields.find((f) => f.name === member);
      const hidden = field && hides(field);
      const label = field
        ? new Map(hidden ? [[key, hidden]] : [])
        : labelOf(holder.derived?.find((d) => d.name === member)?.expr, {
            memberLabel: (o, m) => scope.memberLabel(o ?? holder.name, m),
            functionOf: (o, n) => scope.functionOf(o ?? holder.name, n),
            ...unwaived,
          });
      known.set(key, label);
      return label;
    },
    functionOf: (owner, name) =>
      owner === undefined ? undefined : read.get(owner)?.functions?.find((f) => f.name === name),
    operationOf(owner, name) {
      const agg = aggregates.get(owner);
      return [...(agg?.operations ?? []), ...(agg?.destroys ?? [])].find((o) => o.name === name);
    },
    serviceOf: (service, op) =>
      ctx.domainServices?.find((s) => s.name === service)?.operations.find((o) => o.name === op),
    valueObjectOf: (name) => ctx.valueObjects.find((v) => v.name === name),
    workflowFunctionOf: (workflow, name) =>
      ctx.workflows.find((w) => w.name === workflow)?.functions?.find((f) => f.name === name),
    contentOf(owner) {
      const inside = new Set<Holder>();
      const enter = (name: string): void => {
        const holder = read.get(name);
        if (!holder || inside.has(holder)) return;
        inside.add(holder);
        const entity = aggregates.get(name) ?? parts.find((p) => p.name === name);
        for (const c of entity?.contains ?? []) enter(c.partName);
      };
      enter(owner);
      return new Map(
        [...inside].flatMap((e) => e.fields.flatMap((f) => [...scope.memberLabel(e.name, f.name)])),
      );
    },
    isError: (tag) => errors.has(tag),
    partOf(owner, member) {
      const entity = aggregates.get(owner) ?? parts.find((p) => p.name === owner);
      const contained = entity?.contains.find((c) => c.name === member)?.partName;
      return contained ?? entityNameOf(entity?.fields.find((f) => f.name === member)?.type);
    },
  };
  return scope;
}
