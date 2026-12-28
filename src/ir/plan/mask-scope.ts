// What the names in a context's bodies resolve against, for the label flow
// (`src/ir/enrich/mask-flow.ts`).

import { type BodyScope, entityNameOf, type Label, labelOf, NOBODY } from "../enrich/mask-flow.js";
import { conjoinPredicates } from "../enrich/mask-members.js";
import type {
  BoundedContextIR,
  DerivedIR,
  EventIR,
  ExprIR,
  FieldIR,
  FunctionIR,
  TypeIR,
} from "../types/loom-ir.js";
import type { LoweredFieldIR } from "../types/lowered.js";
import { canonicalDestroy, factoryCreate } from "../util/canonical-lifecycle.js";
import { eventNames, eventsNamed } from "../util/events-named.js";
import { fieldMask } from "../util/mask-of.js";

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
  /** Whether no read serves `field` of `owner`, so it may take any value. */
  keepsSecret: (owner: string, field: string) => boolean;
}

/** What hides a field: the label a value read from it carries, absent when any
 *  reader of its row may read it. */
type Hides = (f: FieldIR) => ExprIR | undefined;

/** What hides a declared field, whichever record declares it. */
const hiddenByDeclaration: Hides = (f) => (f.access === "secret" ? NOBODY : fieldMask(f));

/** What a body reads off an event it names.  Where the name is declared more
 *  than once, each field hides what any declaration hides: `secret` if one is,
 *  else under every mask they declare. */
function heard(name: string, declarations: readonly EventIR[]): Holder {
  const byField = new Map<string, FieldIR[]>();
  for (const f of declarations.flatMap((e) => e.fields)) {
    byField.set(f.name, [...(byField.get(f.name) ?? []), f]);
  }
  return { name, fields: [...byField.values()].map(joined) };
}

function joined(same: FieldIR[]): FieldIR {
  const first = same.find((f) => f.access === "secret") ?? same[0]!;
  const masks = same.map(fieldMask).filter((m) => m !== undefined);
  if (first.access === "secret" || masks.length === 0) return first;
  const maskUnless = conjoinPredicates(masks)!;
  const hidden = { ...first, maskUnless } satisfies Partial<LoweredFieldIR>;
  return hidden;
}

/** The scope of `ctx`'s bodies.  `forOthers` asks for a value somebody else
 *  reads later: an event's masks count there, where the stream the present
 *  caller reads has them applied already.  A projection's row and a workflow's
 *  instance are redacted only when they are answered whole, so a column a body
 *  takes off one carries its mask either way.  `hides` follows another property
 *  than the mask.  `unwaived` reads through `exposed(…)`. */
export function maskScope(
  ctx: BoundedContextIR,
  opts: { forOthers?: true; hides?: Hides; unwaived?: true } = {},
): MaskScope {
  const aggregates = new Map(ctx.aggregates.map((a) => [a.name, a] as const));
  const parts = ctx.aggregates.flatMap((a) => a.parts);
  const projected: Holder[] = ctx.projections.map((p) => ({ name: p.name, fields: p.stateFields }));
  const events: Holder[] = eventNames(ctx).map((name) => heard(name, eventsNamed(ctx, name)));
  const rows: Holder[] = [...events, ...projected];
  const states: Holder[] = ctx.workflows.map((w) => ({
    name: w.name,
    fields: w.stateFields ?? [],
  }));
  const hides = opts.hides ?? hiddenByDeclaration;
  const byName = (hs: readonly Holder[]): ReadonlyMap<string, Holder> =>
    new Map([...hs].reverse().map((h) => [h.name, h] as const));
  // A field may hold a value object a sibling context declares.
  const valueObjects = [...ctx.valueObjects, ...(ctx.siblingValueObjects ?? [])];
  const entities: readonly Holder[] = [...ctx.aggregates, ...parts, ...valueObjects];
  const written = byName([...entities, ...rows, ...states]);
  const read = opts.forOthers ? written : byName([...entities, ...projected, ...states]);
  const errors = new Set(ctx.payloads.filter((p) => p.kind === "error").map((p) => p.name));
  const known = new Map<string, Label>();

  const unwaived = opts.unwaived ? { unwaived: true as const } : {};
  const scope: MaskScope = {
    ...unwaived,
    fieldOf: (owner, field) => written.get(owner)?.fields.find((f) => f.name === field),
    keepsSecret: (owner, field) => scope.fieldOf(owner, field)?.access === "secret",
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
            insideOf: scope.insideOf!,
            ...unwaived,
          });
      known.set(key, label);
      return label;
    },
    functionOf: (owner, name) =>
      owner === undefined ? undefined : read.get(owner)?.functions?.find((f) => f.name === name),
    derivedOf: (owner, member) =>
      owner === undefined
        ? undefined
        : read.get(owner)?.derived?.find((d) => d.name === member)?.expr,
    insideOf: (name) => (valueObjects.some((v) => v.name === name) ? scope.contentOf(name) : NONE),
    createOf: (owner) => factoryCreate(aggregates.get(owner)),
    destroyOf: (owner) => canonicalDestroy(aggregates.get(owner)) ?? undefined,
    operationOf(owner, name) {
      const agg = aggregates.get(owner);
      return [...(agg?.operations ?? []), ...(agg?.destroys ?? [])].find((o) => o.name === name);
    },
    serviceOf: (service, op) =>
      ctx.domainServices?.find((s) => s.name === service)?.operations.find((o) => o.name === op),
    valueObjectOf: (name) => valueObjects.find((v) => v.name === name),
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
        for (const f of holder.fields) {
          const t = f.type.kind === "optional" ? f.type.inner : f.type;
          const held = t.kind === "array" ? t.element : t;
          if (held.kind === "valueobject") enter(held.name);
        }
      };
      enter(owner);
      return new Map(
        [...inside].flatMap((e) => e.fields.flatMap((f) => [...scope.memberLabel(e.name, f.name)])),
      );
    },
    isError: (tag) => errors.has(tag),
    refsTo(part) {
      const points = (t: TypeIR): boolean =>
        t.kind === "optional" ? points(t.inner) : t.kind === "id" && t.targetName === part;
      const holders = ctx.aggregates.flatMap((a) =>
        a.parts.some((p) => p.name === part) ? [a, ...a.parts] : [],
      );
      return new Map(
        holders.flatMap((h) =>
          h.fields
            .filter((f) => points(f.type))
            .flatMap((f) => [...scope.memberLabel(h.name, f.name)]),
        ),
      );
    },
    rowOf(projection) {
      const p = ctx.projections.find((x) => x.name === projection);
      const { rowMasks = [], joinMasks = [] } = p?.query ?? {};
      if (!p || rowMasks.length + joinMasks.length === 0) return undefined;
      const labelled = new Map<string, ExprIR>();
      for (const { field, seenWhen } of [...rowMasks, ...joinMasks]) {
        const other = labelled.get(field);
        labelled.set(field, conjoinPredicates([...(other ? [other] : []), seenWhen])!);
      }
      return new Map(
        p.stateFields.map(({ name }) => {
          const seenWhen = labelled.get(name);
          return [name, seenWhen ? new Map([[`${projection}.${name}`, seenWhen]]) : NONE] as const;
        }),
      );
    },
    partOf(owner, member) {
      const entity = aggregates.get(owner) ?? parts.find((p) => p.name === owner);
      const contained = entity?.contains.find((c) => c.name === member)?.partName;
      return contained ?? entityNameOf(entity?.fields.find((f) => f.name === member)?.type);
    },
  };
  return scope;
}

/** The context of `contexts`, one system's, that declares `owner`, `ctx` first:
 *  an `exists` may read a row of another one. */
export function homeOf(
  owner: string,
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): BoundedContextIR {
  const declares = (c: BoundedContextIR): boolean =>
    [...c.aggregates.flatMap((a) => [a, ...a.parts]), ...c.valueObjects].some(
      (h) => h.name === owner,
    );
  return declares(ctx) ? ctx : (contexts.find(declares) ?? ctx);
}

/** The mask scope of whichever context declares an owner (`homeOf`). */
export function scopesOf(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): (owner: string) => MaskScope {
  const known = new Map<BoundedContextIR, MaskScope>();
  return (owner) => {
    const home = homeOf(owner, ctx, contexts);
    const scope = known.get(home) ?? maskScope(home);
    known.set(home, scope);
    return scope;
  };
}
