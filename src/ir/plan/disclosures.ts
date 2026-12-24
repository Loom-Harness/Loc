// What each entry can disclose: for every shape an entry answers rows of, the
// `sensitive(…)` fields those rows can carry, and whose data each one is.
//
// This is the fact behind `observe onDisclose` (`read-observers.ts`).  It is
// derived, never declared:
//
//   - which rows leave an entry is its mask points' answer (`mask-points.ts`),
//     and whether the entry fires the read join points its kind's
//     (`ENTRY_KINDS[k].reads`);
//   - which tagged fields a served member carries is the label flow's
//     (`mask-scope.ts`), asked about the tags instead of the masks: a
//     `derived` computed from a tagged field discloses that field.  Every
//     tagged field a read serves declares `mask unless`, `internal` or
//     `secret` (`loom.sensitive-served-unmasked`), so a disclosed field is one
//     whose mask let it through;
//   - whose data a field is, is `dataSubject`'s.
//
// What a query-time projection serves of a joined or source aggregate is
// disclosed twice over: as the projection's row, to the reading context's
// observers, and as the aggregate's, to its own context's.
//
// `test/system/disclosure-census.test.ts` keeps every other module from
// deriving any of this again.

import { labelOf } from "../enrich/mask-flow.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  FieldIR,
  ProjectionIR,
  TypeIR,
} from "../types/loom-ir.js";
import { aggregateArg } from "../types/projection.js";
import { declaredResponseFor } from "../util/declared-response.js";
import { projectionSourceContext } from "../util/projection-source.js";
import { responseWireFor } from "../util/response-wire.js";
import { ENTRY_KINDS, type Entry, entryCommand } from "./entry-surface.js";
import { gatheredRead } from "./gathered-read.js";
import { labelledAnswers } from "./mask-answers.js";
import type { MaskPoint } from "./mask-points.js";
import { type MaskScope, maskScope } from "./mask-scope.js";
import { readObserversAt, type ServedShape } from "./read-observers.js";
import { sensitivePaths } from "./sensitive-paths.js";

/** Whose data a tagged field is: the row that holds it, or the row its `X id`
 *  field names. */
export type DataSubject =
  | { readonly kind: "row" }
  | { readonly kind: "field"; readonly field: string; readonly type: string };

/** One tagged field an answer can serve in clear. */
export interface DisclosedField {
  /** The entity, event, projection or workflow that declares it. */
  readonly owner: string;
  readonly field: string;
  readonly tags: readonly string[];
  /** The served members that carry it, dotted into contained parts. */
  readonly members: readonly string[];
  /** Undefined when nothing says whose data it is
   *  (`loom.disclosure-subject-unresolved`). */
  readonly subject: DataSubject | undefined;
  /** It stands in a row that sums up many (`group by`), so no row can be named
   *  for it (`loom.disclosure-unnamed`). */
  readonly manyRows?: true;
}

/** The rows of one shape an entry answers, with what they can disclose. */
export interface ServedDisclosures {
  /** The context declaring the shape, whose observers see its rows. */
  readonly context: string;
  readonly shape: ServedShape;
  readonly fields: readonly DisclosedField[];
  /** Each answered row sums up many (`group by`, `count()`), so it is no row of
   *  the shape: `onRead` does not fire, and a tagged field in it names nobody.
   *  The projection that does it. */
  readonly summary?: string;
}

// ── Whose data a field is ────────────────────────────────────────────────────

/** The declaration a tagged field stands in: its own row, and the aggregate
 *  around it when that row is a contained part. */
export interface SubjectHolder {
  readonly fields: readonly FieldIR[];
  /** The aggregate a contained part belongs to. */
  readonly root?: { readonly fields: readonly FieldIR[] };
  /** The aggregate an event is raised by: a field naming it is the row. */
  readonly self?: string;
}

/** The aggregate an `X id` field points at. */
function idTarget(t: TypeIR): string | undefined {
  if (t.kind === "optional") return idTarget(t.inner);
  return t.kind === "id" ? t.targetName : undefined;
}

/** Roles the runtime writes (`tenantId`, `createdBy`): no answer to whose data
 *  the author's own fields are. */
const RUNTIME_ROLES: ReadonlySet<string> = new Set(["managed", "token", "internal"]);

/** The `X id` fields the author wrote on `holder`. */
const references = (h: { fields: readonly FieldIR[] }, self?: string): FieldIR[] =>
  h.fields.filter((f) => {
    const target = idTarget(f.type);
    return target !== undefined && target !== self && !RUNTIME_ROLES.has(f.access ?? "");
  });

/** Whose data `field` is.
 *
 *  Written `of <field>`, it is the row that `X id` field names.  Unwritten, it
 *  is the row itself, but only where the row references no other: a `Visit`
 *  that names a patient and a doctor could be about either, and guessing would
 *  put the wrong person in the trail.  Undefined when neither holds. */
export function dataSubject(field: FieldIR, holder: SubjectHolder): DataSubject | undefined {
  if (field.subjectField !== undefined) {
    const named = [...holder.fields, ...(holder.root?.fields ?? [])].find(
      (f) => f.name === field.subjectField,
    );
    const type = named && idTarget(named.type);
    return type === undefined ? undefined : { kind: "field", field: named!.name, type };
  }
  const refs = [
    ...references(holder, holder.self),
    ...(holder.root ? references(holder.root) : []),
  ];
  return refs.length === 0 ? { kind: "row" } : undefined;
}

// ── What a served member carries ─────────────────────────────────────────────

/** Tagged field (`<Owner>.<field>`) → the served members that carry it. */
type Carried = Map<string, { members: Set<string>; manyRows?: true; via?: FieldIR }>;

const TAGGED: ExprIR = { kind: "literal", lit: "bool", value: "false" };
const isTagged = (f: FieldIR): boolean => (f.sensitivity?.length ?? 0) > 0;

/** The label flow of `ctx`, following the tags instead of the masks, and through
 *  `exposed(…)`: a value a waiver lets out is disclosed all the same. */
const tagScopes = new WeakMap<BoundedContextIR, MaskScope>();
function tagScope(ctx: BoundedContextIR): MaskScope {
  let scope = tagScopes.get(ctx);
  if (!scope) {
    scope = maskScope(ctx, {
      forOthers: true,
      unwaived: true,
      hides: (f) => (isTagged(f) ? TAGGED : undefined),
    });
    tagScopes.set(ctx, scope);
  }
  return scope;
}

function carry(
  out: Carried,
  key: string,
  member: string,
  extra: { manyRows?: true; via?: FieldIR },
) {
  const seen = out.get(key) ?? { members: new Set<string>() };
  seen.members.add(member);
  if (extra.manyRows) seen.manyRows = true;
  if (extra.via) seen.via = extra.via;
  out.set(key, seen);
}

/** The tagged fields inside the value object `f` holds, as `<VO>.<field>`.
 *  `sensitivePaths` ends at a tagged field, which covers all it holds; an
 *  observer picks by tag, so what a tagged field holds under another tag is
 *  looked for too. */
function insideValue(f: FieldIR, ctx: BoundedContextIR, seen = new Set<string>()): string[] {
  return sensitivePaths({ fields: [{ ...f, sensitivity: undefined }] }, ctx).flatMap((p) => {
    const key = `${p.owner?.name}.${p.field.name}`;
    const hidden = p.readers.slice(1).some((r) => r.access === "internal" || r.access === "secret");
    if (hidden || seen.has(key)) return [];
    seen.add(key);
    return [key, ...insideValue(p.field, ctx, seen)];
  });
}

/** One served member of `owner`: what it carries itself, and what a value
 *  object it holds carries. */
function carryMember(
  out: Carried,
  owner: { name: string; fields: readonly FieldIR[] },
  member: string,
  as: string,
  ctx: BoundedContextIR,
): void {
  for (const key of tagScope(ctx).memberLabel(owner.name, member).keys()) carry(out, key, as, {});
  const field = owner.fields.find((f) => f.name === member);
  if (field) for (const key of insideValue(field, ctx)) carry(out, key, as, { via: field });
}

/** What the response rows of `agg` carry, its contained parts' included. */
function carriedByRow(agg: AggregateIR, ctx: BoundedContextIR): Carried {
  const out: Carried = new Map();
  const visit = (
    ent: AggregateIR | AggregateIR["parts"][number],
    path: string,
    within: ReadonlySet<string>,
  ): void => {
    if (within.has(ent.name) || !declaredResponseFor(ctx.payloads, ent)) return;
    for (const row of responseWireFor(ctx.payloads, ent)) {
      const as = `${path}${row.name}`;
      const el = row.type.kind === "array" ? row.type.element : row.type;
      const part =
        row.source === "containment" && el.kind === "entity"
          ? agg.parts.find((p) => p.name === el.name)
          : undefined;
      if (part) visit(part, `${as}.`, new Set([...within, ent.name]));
      else carryMember(out, ent, row.name, as, ctx);
    }
  };
  visit(agg, "", new Set());
  return out;
}

/** What a row read off plain declared fields (a folded projection's, a
 *  workflow's instance) carries. */
function carriedByFields(
  owner: { name: string; fields: readonly FieldIR[] },
  ctx: BoundedContextIR,
): Carried {
  const out: Carried = new Map();
  for (const f of owner.fields)
    if (f.access !== "internal" && f.access !== "secret")
      carryMember(out, owner, f.name, f.name, ctx);
  return out;
}

/** Whether each row of `p` sums up many rows of its source: it groups them, or
 *  computes a column over them all. */
function summarises(p: ProjectionIR): boolean {
  const q = p.query;
  return !!q && ((q.groupBy ?? []).length > 0 || (q.selects ?? []).some((s) => s.aggregate));
}

/** What the rows of a query-time projection carry of the rows they are read
 *  from: each `select`, by the names its expression reads. */
function carriedBySelects(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): Carried {
  const q = p.query!;
  const sources = gatheredRead(p, host, { contexts });
  const home = projectionSourceContext(p, host, contexts) ?? host;
  if (!q.selects) {
    const from = sources.find((s) => s.role === "from")?.aggregate;
    if (from) return carriedByRow(from, home);
    const fold = home.projections.find((x) => x.name === q.source);
    return fold ? carriedByFields({ name: fold.name, fields: fold.stateFields }, home) : new Map();
  }
  const contextOf = (owner: string): BoundedContextIR => {
    const read = sources.find(
      (s) => s.aggregate.name === owner || s.aggregate.parts.some((x) => x.name === owner),
    );
    return contexts.find((c) => c.name === read?.context) ?? home;
  };
  const scope = {
    unwaived: true as const,
    memberLabel: (owner: string | undefined, member: string) => {
      const name = owner ?? q.source ?? p.name;
      return tagScope(contextOf(name)).memberLabel(name, member);
    },
    functionOf: (owner: string | undefined, name: string) => {
      const of = owner ?? q.source ?? p.name;
      return tagScope(contextOf(of)).functionOf(of, name);
    },
  };
  const out: Carried = new Map();
  const many = summarises(p) ? { manyRows: true as const } : {};
  for (const s of q.selects) {
    const read = labelOf(aggregateArg(s.aggregate) ?? s.expr, scope);
    for (const key of read.keys()) carry(out, key, s.field, many);
  }
  return out;
}

// ── The fact ─────────────────────────────────────────────────────────────────

/** The declaration of tagged field `key`, where `via` is the field of the row
 *  that holds the value object it sits in. */
function declared(
  key: string,
  via: FieldIR | undefined,
  contexts: readonly BoundedContextIR[],
): { field: FieldIR; subject: DataSubject | undefined } | undefined {
  const [owner, name] = key.split(".") as [string, string];
  const at = (fields: readonly FieldIR[]) => fields.find((f) => f.name === name);
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      const own = agg.name === owner ? at(agg.fields) : undefined;
      if (own) return { field: own, subject: dataSubject(own, agg) };
      const part = agg.parts.find((x) => x.name === owner);
      const inner = part && at(part.fields);
      if (part && inner)
        return { field: inner, subject: dataSubject(inner, { fields: part.fields, root: agg }) };
    }
    for (const row of [
      ...ctx.projections.map((p) => ({ name: p.name, fields: p.stateFields })),
      ...ctx.workflows.map((w) => ({ name: w.name, fields: w.stateFields ?? [] })),
    ]) {
      const own = row.name === owner ? at(row.fields) : undefined;
      if (own) return { field: own, subject: dataSubject(own, row) };
    }
    const vo = ctx.valueObjects.find((v) => v.name === owner);
    const inner = vo && at(vo.fields);
    if (inner && via) {
      const holder = [
        ...ctx.aggregates,
        ...ctx.aggregates.flatMap((a) => a.parts.map((x) => ({ fields: x.fields, root: a }))),
        ...ctx.projections.map((p) => ({ fields: p.stateFields })),
        ...ctx.workflows.map((w) => ({ fields: w.stateFields ?? [] })),
      ].find((h) => h.fields.includes(via));
      // The row says whose the value is, on the field that holds it.
      return { field: inner, subject: holder && dataSubject(via, holder) };
    }
  }
  return undefined;
}

function disclosed(carried: Carried, contexts: readonly BoundedContextIR[]): DisclosedField[] {
  return [...carried].flatMap(([key, { members, manyRows, via }]) => {
    const found = declared(key, via, contexts);
    if (!found) return [];
    const [owner, field] = key.split(".") as [string, string];
    return [
      {
        owner,
        field,
        tags: found.field.sensitivity ?? [],
        members: [...members],
        subject: found.subject,
        ...(manyRows ? { manyRows } : {}),
      },
    ];
  });
}

/** The concrete aggregates a row of `agg` can be: itself, or for an abstract
 *  base every aggregate that extends it, whose own response each row takes. */
function concretes(agg: AggregateIR, ctx: BoundedContextIR): AggregateIR[] {
  if (!agg.isAbstract) return [agg];
  return ctx.aggregates
    .filter((a) => a.extendsAggregate === agg.name)
    .flatMap((a) => concretes(a, ctx));
}

/** The shapes the rows at `point` are served as. */
function servedAt(point: MaskPoint, contexts: readonly BoundedContextIR[]): ServedDisclosures[] {
  const ctx = contexts.find((c) => c.name === point.context);
  if (!ctx) return [];
  const through = contexts.find((c) => c.name === point.through?.context);
  const p = through?.projections.find((x) => x.name === point.through?.projection);
  if (through && p) {
    const all = disclosed(carriedBySelects(p, through, contexts), contexts);
    const row = { context: through.name, shape: { kind: "projection", name: p.name } as const };
    const summary = summarises(p) ? { summary: p.name } : {};
    const out: ServedDisclosures[] = [{ ...row, fields: all, ...summary }];
    if ("aggregate" in point) {
      const agg = ctx.aggregates.find((a) => a.name === point.aggregate);
      const names = new Set([
        point.aggregate,
        ...(agg?.parts ?? []).map((x) => x.name),
        ...ctx.valueObjects.map((v) => v.name),
      ]);
      out.push({
        context: ctx.name,
        shape: { kind: "aggregate", name: point.aggregate },
        fields: all.filter((f) => names.has(f.owner)),
        ...summary,
      });
    }
    return out;
  }
  switch (point.kind) {
    case "response":
    case "history": {
      const agg = ctx.aggregates.find((a) => a.name === point.aggregate);
      return (agg ? concretes(agg, ctx) : []).map((a) => ({
        context: ctx.name,
        shape: { kind: "aggregate", name: a.name },
        fields: disclosed(carriedByRow(a, ctx), contexts),
      }));
    }
    case "eventStream": {
      const agg = ctx.aggregates.find((a) => a.name === point.aggregate);
      const fields = (agg?.appliers ?? []).flatMap((a) => {
        const event = ctx.events.find((e) => e.name === a.event);
        return (event?.fields ?? []).filter(isTagged).map((f) => ({
          owner: a.event,
          field: f.name,
          tags: f.sensitivity ?? [],
          members: [f.name],
          subject: dataSubject(f, { fields: event!.fields, self: point.aggregate }),
        }));
      });
      return [{ context: ctx.name, shape: { kind: "aggregate", name: point.aggregate }, fields }];
    }
    case "projectionRows": {
      const row = ctx.projections.find((x) => x.name === point.projection);
      const fields = row ? carriedByFields({ name: row.name, fields: row.stateFields }, ctx) : null;
      return [
        {
          context: ctx.name,
          shape: { kind: "projection", name: point.projection },
          fields: fields ? disclosed(fields, contexts) : [],
        },
      ];
    }
    case "workflowInstance": {
      const wf = ctx.workflows.find((w) => w.name === point.workflow);
      const fields = wf
        ? carriedByFields({ name: wf.name, fields: wf.stateFields ?? [] }, ctx)
        : null;
      return [
        {
          context: ctx.name,
          shape: { kind: "workflow", name: point.workflow },
          fields: fields ? disclosed(fields, contexts) : [],
        },
      ];
    }
    // A push fires no read join point (`ENTRY_KINDS.realtimeEvents`).
    case "eventFrame":
      return [];
    // Reached only through a projection, answered above.
    case "projectionSource":
    case "projectionJoin":
      return [];
    default: {
      const unknown: never = point;
      return unknown;
    }
  }
}

/** What a row of `agg` can disclose wherever it is served, and to whom it
 *  matters: undefined when no observer of its context records it. */
export function recordedRow(
  agg: AggregateIR,
  ctx: BoundedContextIR,
): { readonly fields: readonly DisclosedField[] } | undefined {
  const shape = { kind: "aggregate", name: agg.name } as const;
  const onDisclose = readObserversAt(ctx, shape, "disclose");
  const fields = disclosed(carriedByRow(agg, ctx), [ctx]).filter((f) =>
    onDisclose.some((o) => !o.tags || o.tags.some((t) => f.tags.includes(t))),
  );
  return fields.length > 0 || readObserversAt(ctx, shape, "read").length > 0
    ? { fields }
    : undefined;
}

/** Whether `entry` runs the read observers of the rows it answers. */
export function firesReads(entry: Pick<Entry, "kind" | "principal">): boolean {
  const { reads } = ENTRY_KINDS[entry.kind];
  // The system principal discloses nothing to anyone.
  return entry.principal !== "system" && (reads === "body" || Array.isArray(reads));
}

/** What `command.name` is to a read observer of `entry`, or undefined when the
 *  entry runs none: the handler its route names, else the projection or
 *  workflow it reads, else the aggregate read (`Visit.history`).  A command
 *  that answers rows keeps its own name (`entryCommand`). */
export function entryReadName(
  entry: Pick<Entry, "kind" | "owner" | "trigger">,
): string | undefined {
  const { reads } = ENTRY_KINDS[entry.kind];
  if (reads !== "body" && !Array.isArray(reads)) return undefined;
  const command = entryCommand(entry);
  if (command) return command.name;
  const { handler, projection, workflow, aggregate } = entry.owner;
  return handler ?? projection ?? workflow ?? (aggregate && `${aggregate}.${entry.kind}`);
}

/** Every shape `entry` answers rows of, each once, with the tagged fields its
 *  rows can carry.  Empty for an entry that fires no read join point. */
export function entryDisclosures(
  entry: Pick<Entry, "kind" | "principal" | "maskPoints">,
  contexts: readonly BoundedContextIR[],
): ServedDisclosures[] {
  if (!firesReads(entry)) return [];
  const out = new Map<string, ServedDisclosures>();
  for (const point of entry.maskPoints) {
    for (const s of servedAt(point, contexts)) {
      const key = `${s.context}/${s.shape.kind}/${s.shape.name}`;
      const seen = out.get(key);
      const known = new Set(seen?.fields.map((f) => `${f.owner}.${f.field}`));
      const added = s.fields.filter((f) => !known.has(`${f.owner}.${f.field}`));
      out.set(key, { ...s, fields: [...(seen?.fields ?? []), ...added] });
    }
  }
  return [...out.values()];
}

/** A tagged field a routed body answers as a value of its own, outside the row
 *  it belongs to: copied into a record, or computed from. */
export interface CopiedDisclosure {
  /** The handler, `create` or `<Agg>.<operation>` that answers. */
  readonly unit: string;
  readonly owner: string;
  readonly field: string;
  readonly tags: readonly string[];
}

/** Every such copy the bodies of `ctx` answer, whether `exposed(…)` accepts it
 *  or a gate admits only callers the mask admits: the value reaches a caller
 *  either way, and no row can be named for it. */
export function copiedDisclosures(ctx: BoundedContextIR): CopiedDisclosure[] {
  const out = new Map<string, CopiedDisclosure>();
  for (const a of labelledAnswers(ctx, tagScope(ctx))) {
    const found = declared(a.via, undefined, [ctx]);
    const [owner, field] = a.via.split(".") as [string, string];
    if (found)
      out.set(`${a.unit}<${a.via}`, {
        unit: a.unit,
        owner,
        field,
        tags: found.field.sensitivity ?? [],
      });
  }
  return [...out.values()];
}
