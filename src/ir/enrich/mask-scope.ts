// What the names in a context's bodies resolve against, for the label flow
// (`mask-flow.ts`).  `maskScope` (`src/ir/plan/mask-scope.ts`) is the one a plan
// or a check asks: it also knows the handler a sent record reaches.

import { storedEventField } from "../../util/builtin-aggregates.js";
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
import { declaredResponseFor } from "../util/declared-response.js";
import { eventNames, eventsNamed } from "../util/events-named.js";
import { concretesBelow } from "../util/inheritance.js";
import { letterEvents } from "../util/letter-events.js";
import { fieldMask } from "../util/mask-of.js";
import type { ClaimReading } from "../util/row-scope.js";
import { forApiRead } from "../util/wire-access.js";
import {
  type AnsweringUnit,
  type BodyScope,
  bareOwner,
  computedLabel,
  entityNameOf,
  exprKey,
  type HiddenMember,
  hiddenMember,
  type Label,
  NOBODY,
  ownerName,
  placedOwner,
  type ReadCall,
  type RowsRead,
  revealing,
  revealsToNobody,
} from "./mask-flow.js";
import { conjoinPredicates } from "./mask-members.js";

/** A record whose fields a body can read or write. */
interface Holder {
  name: string;
  fields: readonly FieldIR[];
  derived?: readonly DerivedIR[];
  functions?: readonly FunctionIR[];
  /** For a response record, the entity it describes. */
  of?: string;
}

const NONE: Label = new Map();

export interface MaskScope extends BodyScope {
  redactedLabel: (owner: string, member: string) => Label;
  /** `asked` names what is being asked about already. */
  contentOf: (owner: string, asked?: ReadonlySet<string>) => Label;
  /** The declared field `field` of the entity, event, projection or workflow
   *  `owner`. */
  fieldOf: (owner: string, field: string) => FieldIR | undefined;
  /** Whether no read serves `field` of `owner`, so it may take any value. */
  keepsSecret: (owner: string, field: string) => boolean;
}

/** What hides a field: the label a value read from it carries, absent when any
 *  reader of its row may read it. */
export type Hides = (f: FieldIR) => ExprIR | undefined;

/** The body the record `record`, sent in `ctx`, reaches. */
export type SentUnit = (ctx: BoundedContextIR, record: string) => AnsweringUnit | undefined;

export interface MaskScopeOptions {
  forOthers?: true;
  hides?: Hides;
  unwaived?: true;
  /** The fields of every other record the contexts declare hide as an entity's do. */
  records?: true;
  keptBy?: BodyScope["keptBy"];
  valuesOnly?: true;
  /** As in `FlowScope`. */
  claims?: ClaimReading;
  /** What picks the rows of a read a body of a context makes. */
  rowsRead?: (ctx: BoundedContextIR, read: ReadCall) => RowsRead | undefined;
}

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

/** What several declarations of one name hide, together. */
function join(labels: readonly Label[]): Label {
  if (labels.length <= 1) return labels[0] ?? NONE;
  const out = new Map<string, HiddenMember>();
  for (const [key, m] of labels.flatMap((l) => [...l])) {
    const other = out.get(key);
    const both = other && [other.unless, m.unless];
    const unless = both && (both.find(revealsToNobody) ?? conjoinPredicates(both)!);
    out.set(key, unless ? { ...m, unless } : m);
  }
  return out;
}

const entitiesOf = (ctx: BoundedContextIR) => ctx.aggregates.flatMap((a) => [a, ...a.parts]);

/** The declared response records of `ctx`, each with the entity whose rows it
 *  describes: a field of the record hides what the entity's field hides. */
function responsesOf(ctx: BoundedContextIR): Holder[] {
  return entitiesOf(ctx).flatMap((entity) => {
    const record = declaredResponseFor(ctx.payloads, entity);
    return record ? [{ name: record.name, fields: record.fields, of: entity.name }] : [];
  });
}

/** Whether `ctx` declares the entity, value object or response record `name`. */
const declares = (ctx: BoundedContextIR, name: string): boolean =>
  [...entitiesOf(ctx), ...ctx.valueObjects, ...responsesOf(ctx)].some((h) => h.name === name);

/** Whether `ctx` declares the record `name`. */
const declaresRecord = (ctx: BoundedContextIR, name: string): boolean =>
  ctx.payloads.some((p) => p.name === name && p.kind !== "event");

/** The scope of `ctx`'s bodies.  `contexts` are the system's: a query sent to
 *  another one answers a row or a response record of that context, and an `exists`
 *  may read one of its rows.  A name written with its context (`ownerName`) is asked
 *  there.  A bare one `ctx` does not declare is asked of every context that does:
 *  joining them can only hide more.
 *
 *  `forOthers` asks for a value somebody else
 *  reads later: an event's masks count there, where the stream the present
 *  caller reads has them applied already.  A projection's row and a workflow's
 *  instance are redacted only when they are answered whole, so a column a body
 *  takes off one carries its mask either way.  `hides` follows another property
 *  than the mask.  `unwaived` reads through `exposed(…)`.  Without `sent`, what a body
 *  sends reaches nothing. */
export function namesScope(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  opts: MaskScopeOptions & { sent?: SentUnit } = {},
  scopes: Map<string, MaskScope> = new Map(),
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
  const holds = (c: BoundedContextIR, name: string): boolean =>
    declares(c, name) || (opts.records === true && declaresRecord(c, name));
  const byName = (hs: readonly Holder[]): ReadonlyMap<string, Holder> =>
    new Map([...hs].reverse().map((h) => [h.name, h] as const));
  const entities: readonly Holder[] = [...ctx.aggregates, ...parts, ...ctx.valueObjects];
  // A field may hold a value object another context declares.
  const valueObjects = [ctx, ...contexts].flatMap((c) => c.valueObjects);
  const described = responsesOf(ctx);
  const responses: Holder[] = [
    ...described,
    ...(opts.records ? ctx.payloads : [])
      .filter((p) => p.kind !== "event" && !described.some((r) => r.name === p.name))
      .map((p) => ({ name: p.name, fields: p.fields })),
  ];
  const written = byName([...entities, ...rows, ...states]);
  // A query answers the present caller with its masks applied.
  const read = byName(
    opts.forOthers
      ? [...entities, ...rows, ...states, ...responses]
      : [...entities, ...projected, ...states],
  );
  const errors = new Set(ctx.payloads.filter((p) => p.kind === "error").map((p) => p.name));
  const known = new Map<string, Label>();
  /** The scopes that ask the other way about `forOthers`. */
  const turned = new Map<string, MaskScope>();

  const asked = {
    ...(opts.unwaived ? { unwaived: true as const } : {}),
    ...(opts.valuesOnly ? { valuesOnly: true as const } : {}),
    ...(opts.claims ? { claims: opts.claims } : {}),
  };
  /** The scopes of the other contexts that declare `name`, when `ctx` does not. */
  const elsewhere = (name: string | undefined): readonly MaskScope[] =>
    name === undefined || written.has(name) || holds(ctx, name)
      ? []
      : contexts
          .filter((c) => c.name !== ctx.name && holds(c, name))
          .map((c) => scopes.get(c.name) ?? namesScope(c, contexts, opts, scopes));
  const entityLabel = (record: Holder, member: string): Label =>
    record.of !== undefined && record.fields.some((f) => f.name === member)
      ? scope.memberLabel(record.of, member)
      : NONE;
  /** The concretes below the base `name`: a row read as the base is one of them. */
  const subtypesOf = (name: string): readonly string[] =>
    aggregates.get(name)?.isAbstract ? concretesBelow(name, ctx.aggregates).map((a) => a.name) : [];
  /** `label` with what a concrete that declares `member` again hides besides. */
  const joinRows = (label: Label, concretes: readonly string[], member: string): Label => {
    const out = new Map(label);
    const held = new Set(revealing(label).map(exprKey));
    for (const name of concretes)
      for (const [key, m] of scope.memberLabel(name, member)) {
        if (held.has(exprKey(m.unless))) continue;
        held.add(exprKey(m.unless));
        out.set(key, m);
      }
    return out;
  };
  const byBareName: MaskScope = {
    ...asked,
    ...(opts.keptBy ? { keptBy: opts.keptBy } : {}),
    ...(opts.rowsRead ? { readOf: (read) => opts.rowsRead?.(ctx, read) } : {}),
    fieldOf(owner, field) {
      const own = written.get(owner)?.fields.find((f) => f.name === field);
      const others = elsewhere(owner).flatMap((o) => o.fieldOf(owner, field) ?? []);
      return own ?? (others.length > 0 ? joined(others) : undefined);
    },
    keepsSecret: (owner, field) => scope.fieldOf(owner, field)?.access === "secret",
    memberLabel(owner, member) {
      const holder = owner === undefined ? undefined : read.get(owner);
      if (!holder) return join(elsewhere(owner).map((o) => o.memberLabel(owner, member)));
      if (holder.of) return entityLabel(holder, member);
      const key = `${holder.name}.${member}`;
      const seen = known.get(key);
      if (seen) return seen;
      // A `derived` that reaches itself adds nothing the first visit misses.
      known.set(key, NONE);
      const field = holder.fields.find((f) => f.name === member);
      const derived = holder.derived?.find((d) => d.name === member);
      const hidden = field && hides(field);
      const redacted = opts.forOthers ? scope.redactedLabel(holder.name, member) : NONE;
      const label = redacted.size
        ? redacted
        : field
          ? new Map(hidden ? [hiddenMember(holder.name, member, hidden)] : [])
          : derived
            ? computedLabel(derived.expr, {
                memberLabel: (o, m) => scope.memberLabel(o ?? holder.name, m),
                functionOf: (o, n) => scope.functionOf(o ?? holder.name, n),
                serviceOf: scope.serviceOf,
                insideOf: scope.insideOf,
                ...asked,
              })
            : NONE;
      const everyRow = joinRows(label, subtypesOf(holder.name), member);
      known.set(key, everyRow);
      return everyRow;
    },
    // The column holds an event the context raises or hears, and each read of it leaves out what no
    // read discloses.
    redactedLabel(owner, member) {
      const agg = aggregates.get(owner);
      if (!agg || storedEventField(agg) !== member) return NONE;
      const shown = letterEvents(ctx).flatMap((e) =>
        forApiRead(e.fields).flatMap((f) => {
          const hidden = hides(f);
          const held = f.type.kind === "optional" ? f.type.inner : f.type;
          const row = held.kind === "array" ? held.element : held;
          return [
            ...(hidden ? [hiddenMember(e.name, f.name, hidden)] : []),
            ...(row.kind === "valueobject" ? scope.contentOf(ownerName(row)) : []),
          ];
        }),
      );
      return new Map(shown);
    },
    functionOf: (owner, name) =>
      owner === undefined
        ? undefined
        : (read.get(owner)?.functions?.find((f) => f.name === name) ??
          elsewhere(owner).flatMap((o) => o.functionOf(owner, name) ?? [])[0]),
    derivedOf: (owner, member) =>
      owner === undefined
        ? undefined
        : (read.get(owner)?.derived?.find((d) => d.name === member)?.expr ??
          elsewhere(owner).flatMap((o) => o.derivedOf?.(owner, member) ?? [])[0]),
    subtypesOf: (owner) => (owner === undefined ? [] : subtypesOf(owner)),
    insideOf: (name) => (valueObjects.some((v) => v.name === name) ? scope.contentOf(name) : NONE),
    createOf: (owner) => factoryCreate(aggregates.get(owner)),
    destroyOf: (owner) => canonicalDestroy(aggregates.get(owner)) ?? undefined,
    operationOf(owner, name) {
      const agg = aggregates.get(owner);
      const declared = agg
        ? [...agg.operations, ...agg.destroys]
        : (parts.find((p) => p.name === owner)?.operations ?? []);
      return declared.find((o) => o.name === name);
    },
    serviceOf: (service, op) =>
      ctx.domainServices?.find((s) => s.name === service)?.operations.find((o) => o.name === op),
    valueObjectOf: (name) => valueObjects.find((v) => v.name === name),
    workflowFunctionOf: (workflow, name) =>
      ctx.workflows.find((w) => w.name === workflow)?.functions?.find((f) => f.name === name),
    contentOf(owner, asked = new Set()) {
      // Value objects of several contexts may hold each other.
      const key = `${ctx.name}.${owner}`;
      if (asked.has(key)) return NONE;
      const within = new Set([...asked, key]);
      const others = elsewhere(owner);
      if (others.length > 0) return join(others.map((o) => o.contentOf(owner, within)));
      const inside = new Set<Holder>();
      const foreign: Label[] = [];
      const enter = (name: string): void => {
        if (placedOwner(name)) {
          foreign.push(scope.contentOf(name, within));
          return;
        }
        const holder = read.get(name);
        if (!holder) foreign.push(...elsewhere(name).map((o) => o.contentOf(name, within)));
        if (!holder || inside.has(holder)) return;
        inside.add(holder);
        const entity = aggregates.get(name) ?? parts.find((p) => p.name === name);
        for (const c of entity?.contains ?? []) enter(c.partName);
        for (const f of holder.fields) {
          const t = f.type.kind === "optional" ? f.type.inner : f.type;
          const held = t.kind === "array" ? t.element : t;
          if (held.kind === "valueobject" || (holder.of && held.kind === "entity"))
            enter(ownerName(held));
        }
      };
      enter(owner);
      const own = [...inside].flatMap((e) =>
        e.fields.map((f) => scope.memberLabel(e.name, f.name)),
      );
      return join([...own, ...foreign]);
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
      const { rowMasks = [] } = p?.query ?? {};
      if (!p || rowMasks.length === 0) return undefined;
      const labelled = new Map(rowMasks.map((m) => [m.field, m.seenWhen] as const));
      return new Map(
        p.stateFields.map(({ name }) => {
          const seenWhen = labelled.get(name);
          return [
            name,
            seenWhen ? new Map([hiddenMember(projection, name, seenWhen)]) : NONE,
          ] as const;
        }),
      );
    },
    handlerOf(context, record, forOthers) {
      const home = context === ctx.name ? ctx : contexts.find((c) => c.name === context);
      const unit = home && opts.sent?.(home, record);
      if (!home || !unit) return undefined;
      const same = forOthers === (opts.forOthers === true);
      const asked = { ...opts, forOthers: forOthers ? (true as const) : undefined };
      const of = same ? scopes : turned;
      return { unit, scope: of.get(home.name) ?? namesScope(home, contexts, asked, of) };
    },
    partOf(owner, member) {
      const entity = aggregates.get(owner) ?? parts.find((p) => p.name === owner);
      const contained = entity?.contains.find((c) => c.name === member)?.partName;
      return (
        contained ??
        entityNameOf(entity?.fields.find((f) => f.name === member)?.type) ??
        elsewhere(owner).flatMap((o) => o.partOf(owner, member) ?? [])[0]
      );
    },
  };
  // An owner that carries its context is asked there, by its bare name.
  const at = <T>(owner: string, ask: (scope: MaskScope, name: string) => T): T => {
    if (written.has(owner) || read.has(owner)) return ask(byBareName, owner);
    const home = placedIn(owner, contexts, holds);
    if (!home) return ask(byBareName, bareOwner(owner));
    const { context, name } = home;
    if (context.name === ctx.name) return ask(byBareName, name);
    return ask(scopes.get(context.name) ?? namesScope(context, contexts, opts, scopes), name);
  };
  const scope: MaskScope = {
    ...byBareName,
    fieldOf: (owner, field) => at(owner, (s, n) => s.fieldOf(n, field)),
    // A bare member is the body's own.
    memberLabel: (owner, member) =>
      owner === undefined ? NONE : at(owner, (s, n) => s.memberLabel(n, member)),
    redactedLabel: (owner, member) => at(owner, (s, n) => s.redactedLabel(n, member)),
    functionOf: (owner, name) =>
      owner === undefined ? undefined : at(owner, (s, n) => s.functionOf(n, name)),
    subtypesOf: (owner) =>
      owner === undefined ? [] : at(owner, (s, n) => s.subtypesOf?.(n) ?? []),
    derivedOf: (owner, member) =>
      owner === undefined ? undefined : at(owner, (s, n) => s.derivedOf?.(n, member)),
    contentOf: (owner, asked) => at(owner, (s, n) => s.contentOf(n, asked)),
    insideOf: (name) => at(name, (s, n) => s.insideOf?.(n) ?? NONE),
    valueObjectOf: (name) => at(name, (s, n) => s.valueObjectOf(n)),
    // What a foreign record holds is named as its own context names it.
    partOf: (owner, member) => {
      const part = at(owner, (s, n) => s.partOf(n, member));
      const home = placedIn(owner, contexts)?.context.name;
      return part === undefined || placedOwner(part) || home === undefined || home === ctx.name
        ? part
        : `${home}.${part}`;
    },
  };
  scopes.set(ctx.name, scope);
  return scope;
}

/** The declaration an owner written with its context names. */
function placedIn(
  owner: string,
  contexts: readonly BoundedContextIR[],
  holds = declares,
): { context: BoundedContextIR; name: string } | undefined {
  const placed = placedOwner(owner);
  const context = placed && contexts.find((c) => c.name === placed.context);
  return context && holds(context, placed.name) ? { context, name: placed.name } : undefined;
}

/** The contexts that declare `owner`: the one it is written with, else `ctx` alone when it
 *  does, else each other one (`namesScope`). */
export function homesOf(
  owner: string,
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): readonly BoundedContextIR[] {
  const placed = placedIn(owner, contexts);
  if (placed) return [placed.context];
  const others = declares(ctx, owner) ? [] : contexts.filter((c) => declares(c, owner));
  return others.length > 0 ? others : [ctx];
}
