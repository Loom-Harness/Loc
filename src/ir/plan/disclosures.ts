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

import { storedEventField } from "../../util/builtin-aggregates.js";
import { DEAD_LETTER } from "../../util/builtin-type-names.js";
import {
  type FieldRef,
  type FlowScope,
  type HiddenMember,
  labelOf,
  partMemberKey,
} from "../enrich/mask-flow.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EntityPartIR,
  EventIR,
  ExprIR,
  FieldIR,
  ProjectionIR,
  TypeIR,
} from "../types/loom-ir.js";
import { aggregateArg, isQueryTimeProjection } from "../types/projection.js";
import { declaredResponseFor } from "../util/declared-response.js";
import { projectionSourceContext } from "../util/projection-source.js";
import { findValueObjectInScope } from "../util/reachable-types.js";
import { responseWireFor } from "../util/response-wire.js";
import { walkExprChildren } from "../util/walk.js";
import { forApiRead } from "../util/wire-access.js";
import { auditRowTenant } from "./audit-snapshot.js";
import { answersAcrossTenants } from "./cross-tenant-writes.js";
import { ENTRY_KINDS, type Entry, entryCommand } from "./entry-surface.js";
import { gatheredRead, type JoinedMember } from "./gathered-read.js";
import { labelledAnswers } from "./mask-answers.js";
import { type MaskPoint, readMasks } from "./mask-points.js";
import { homesOf, type MaskScope, maskScope } from "./mask-scope.js";
import { builtWithoutOwner } from "./part-keys.js";
import { readObserversAt, type ServedShape } from "./read-observers.js";
import { sensitivePaths } from "./sensitive-paths.js";

/** Whose data a tagged field is: the row that holds it, or the row its `X id`
 *  field names. */
export type DataSubject =
  | { readonly kind: "row" }
  | {
      readonly kind: "field";
      readonly field: string;
      readonly type: string;
      /** The field of the row whose value object holds `field`. */
      readonly through?: string;
    };

/** One tagged field an answer can serve in clear. */
export interface DisclosedField {
  /** The entity, event, projection or workflow that declares it. */
  readonly owner: string;
  readonly field: string;
  readonly tags: readonly string[];
  /** The served members that carry it, dotted into contained parts. */
  readonly members: readonly string[];
  /** Undefined when its clause names no reference
   *  (`loom.disclosure-subject-field`). */
  readonly subject: DataSubject | undefined;
  /** The stored event that holds it. */
  readonly event?: string;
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
}

/** The aggregate an `X id` field points at. */
function idTarget(t: TypeIR): string | undefined {
  if (t.kind === "optional") return idTarget(t.inner);
  return t.kind === "id" ? t.targetName : undefined;
}

/** Whose data `field` is, as its author wrote it: `of <field>` is the row that
 *  `X id` field names, `of this` the row that holds the field.  Undefined when
 *  the name is no reference (`loom.disclosure-subject-field`). */
export function dataSubject(field: FieldIR, holder: SubjectHolder): DataSubject | undefined {
  if (field.subjectField === undefined) return { kind: "row" };
  const named = [...holder.fields, ...(holder.root?.fields ?? [])].find(
    (f) => f.name === field.subjectField,
  );
  const type = named && idTarget(named.type);
  return type === undefined ? undefined : { kind: "field", field: named!.name, type };
}

/** Whose data `inner` is, a tagged field of the value object `vo` that the
 *  field `via` holds.  `via` is nearer the row, so a clause on it wins; without
 *  one, `inner`'s own clause reads the value object, and its `this` is the row
 *  that holds the value. */
function subjectInValue(
  inner: FieldIR,
  vo: SubjectHolder,
  via: FieldIR,
  holder: SubjectHolder,
): DataSubject | undefined {
  if (isTagged(via)) return dataSubject(via, holder);
  const own = dataSubject(inner, vo);
  return own?.kind === "field" ? { ...own, through: via.name } : own;
}

// ── What a served member carries ─────────────────────────────────────────────

/** Each tagged field, by `keyOf`, with the served members that carry it. */
type Carried = Map<string, { of: FieldRef; members: Set<string>; manyRows?: true; via?: FieldIR }>;

const keyOf = (f: FieldRef): string => partMemberKey(f.owner, f.field);

const same = (a: FieldRef) => (b: FieldRef) => a.owner === b.owner && a.field === b.field;

/** The tagged field a label names. */
function tagged({ owner, member }: HiddenMember): FieldRef {
  if (owner === undefined) throw new Error(`the owner of the tagged field '${member}' is lost`);
  return { owner, field: member };
}

const TAGGED: ExprIR = { kind: "literal", lit: "bool", value: "false" };
const isTagged = (f: FieldIR): boolean => (f.sensitivity?.length ?? 0) > 0;

/** The label flow of `ctx`, following the tags instead of the masks, and through
 *  `exposed(…)`: a value a waiver lets out is disclosed all the same. */
const followTags = (ctx: BoundedContextIR, contexts: readonly BoundedContextIR[]): MaskScope =>
  maskScope(ctx, contexts, {
    forOthers: true,
    unwaived: true,
    hides: (f) => (isTagged(f) ? TAGGED : undefined),
  });

/** The tags the rows of `ctx` carry themselves. */
const tagScopes = new WeakMap<BoundedContextIR, MaskScope>();
function tagScope(ctx: BoundedContextIR): MaskScope {
  let scope = tagScopes.get(ctx);
  if (!scope) {
    scope = followTags(ctx, [ctx]);
    tagScopes.set(ctx, scope);
  }
  return scope;
}

function carry(
  out: Carried,
  of: FieldRef,
  member: string,
  extra: { manyRows?: true; via?: FieldIR },
) {
  const key = keyOf(of);
  const seen = out.get(key) ?? { of, members: new Set<string>() };
  seen.members.add(member);
  if (extra.manyRows) seen.manyRows = true;
  if (extra.via) seen.via = extra.via;
  out.set(key, seen);
}

/** The tagged fields inside the value object `f` holds.
 *  `sensitivePaths` ends at a tagged field, which covers all it holds; an
 *  observer picks by tag, so what a tagged field holds under another tag is
 *  looked for too. */
function insideValue(f: FieldIR, ctx: BoundedContextIR, seen = new Set<string>()): FieldRef[] {
  return sensitivePaths({ fields: [{ ...f, sensitivity: undefined }] }, ctx).flatMap((p) => {
    if (!p.owner) throw new Error(`no value object declares the tagged field '${p.field.name}'`);
    const of = { owner: p.owner.name, field: p.field.name };
    const key = keyOf(of);
    const hidden = p.readers.slice(1).some((r) => r.access === "internal" || r.access === "secret");
    if (hidden || seen.has(key)) return [];
    seen.add(key);
    return [of, ...insideValue(p.field, ctx, seen)];
  });
}

/** The one field of `owner` whose value object holds tagged field `of`.  None
 *  when several do: nothing then says which of them a computed value read. */
function valueHolder(
  of: FieldRef,
  owner: { readonly fields: readonly FieldIR[] },
  ctx: BoundedContextIR,
): FieldIR | undefined {
  const holders = owner.fields.filter((f) => insideValue(f, ctx).some(same(of)));
  return holders.length === 1 ? holders[0] : undefined;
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
  for (const of of [...tagScope(ctx).memberLabel(owner.name, member).values()].map(tagged)) {
    const via = valueHolder(of, owner, ctx);
    carry(out, of, as, via ? { via } : {});
  }
  const field = owner.fields.find((f) => f.name === member);
  if (field) for (const of of insideValue(field, ctx)) carry(out, of, as, { via: field });
}

/** What the response rows of `agg` carry, its contained parts' included. */
const carriedByRow = (agg: AggregateIR, ctx: BoundedContextIR): Carried =>
  carriedByEntity(agg, agg, ctx);

function carriedByEntity(
  root: AggregateIR | EntityPartIR,
  agg: AggregateIR,
  ctx: BoundedContextIR,
): Carried {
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
  visit(root, "", new Set());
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

/** A shape whose rows are kept state: a folded projection, or a workflow. */
export interface StateShape {
  readonly kind: "projection" | "workflow";
  readonly name: string;
}

function carriedByState({ kind, name }: StateShape, ctx: BoundedContextIR): Carried {
  const row = (kind === "projection" ? ctx.projections : ctx.workflows).find(
    (x) => x.name === name,
  );
  return row ? carriedByFields({ name, fields: row.stateFields ?? [] }, ctx) : new Map();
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
  const sources = rowSources(p, host, contexts);
  const home = projectionSourceContext(p, host, contexts) ?? host;
  if (!q.selects) {
    const from = sources.find((s) => s.role === "from")?.aggregate;
    if (from) return carriedByRow(from, home);
    const fold = home.projections.find((x) => x.name === q.source);
    return fold ? carriedByFields({ name: fold.name, fields: fold.stateFields }, home) : new Map();
  }
  const contextOf = sourceContexts(p, host, contexts, sources);
  const scope = selectScope(p, host, contexts, sources);
  const out: Carried = new Map();
  const many = summarises(p) ? { manyRows: true as const } : {};
  for (const s of q.selects) {
    const e = aggregateArg(s.aggregate) ?? s.expr;
    const reads = readsOf(e, sources, q.sourceAlias);
    // A key no read explains is computed from its row by a function.
    for (const m of labelOf(e, scope).values()) carry(out, tagged(m), s.field, many);
    for (const read of reads)
      for (const [of, via] of readCarries(read, scope, contextOf(read.source.declares.name)))
        carry(out, of, s.field, { ...many, ...(via ? { via } : {}) });
  }
  return out;
}

/** The context declaring each entity the selects of `p` read. */
function sourceContexts(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  sources: readonly RowSource[],
): (owner: string) => BoundedContextIR {
  const home = projectionSourceContext(p, host, contexts) ?? host;
  return (owner) => {
    const read = sources.find(
      (s) => s.declares.name === owner || s.aggregate?.parts.some((x) => x.name === owner),
    );
    return contexts.find((c) => c.name === read?.context) ?? home;
  };
}

/** What the names in a select of `p` carry. */
function selectScope(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  sources: readonly RowSource[],
): FlowScope {
  const contextOf = sourceContexts(p, host, contexts, sources);
  const self = p.query?.source ?? p.name;
  return {
    unwaived: true,
    memberLabel: (owner, member) =>
      tagScope(contextOf(owner ?? self)).memberLabel(owner ?? self, member),
    functionOf: (owner, name) => tagScope(contextOf(owner ?? self)).functionOf(owner ?? self, name),
  };
}

/** The rows a select reads, by who declares them: an aggregate, or the folded
 *  projection or workflow a projection is read `from`. */
interface RowSource {
  readonly role: "from" | "join";
  readonly alias?: string;
  /** The context declaring them. */
  readonly context: string;
  readonly shape: ServedShape;
  readonly declares: { readonly name: string; readonly fields: readonly FieldIR[] };
  readonly aggregate?: AggregateIR;
  /** The member that names a row. */
  readonly key: string;
}

function rowSources(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): RowSource[] {
  const gathered = gatheredRead(p, host, { contexts }).map(
    (s): RowSource => ({
      role: s.role,
      ...(s.alias === undefined ? {} : { alias: s.alias }),
      context: s.context,
      shape: { kind: "aggregate", name: s.aggregate.name },
      declares: s.aggregate,
      aggregate: s.aggregate,
      key: "id",
    }),
  );
  const kind = p.query?.sourceKind;
  if (kind !== "projection" && kind !== "workflow") return gathered;
  const home = projectionSourceContext(p, host, contexts) ?? host;
  const state = (kind === "projection" ? home.projections : home.workflows).find(
    (x) => x.name === p.query?.source,
  );
  if (!state?.correlationField) return gathered;
  return [
    {
      role: "from",
      context: home.name,
      shape: { kind, name: state.name },
      declares: { name: state.name, fields: state.stateFields ?? [] },
      key: state.correlationField,
    },
    ...gathered,
  ];
}

/** One member a `select` reads off a row of `source`. */
interface SourceRead {
  readonly source: RowSource;
  readonly member: JoinedMember;
  /** The member, with what is read out of its value (`p.home.street`). */
  readonly expr: ExprIR;
}

/** The tagged fields the value `read` takes off its row carries, each with the
 *  field holding the value object it sits in. */
function readCarries(
  { source: { declares, aggregate }, member, expr }: SourceRead,
  scope: FlowScope,
  ctx: BoundedContextIR,
): [of: FieldRef, via: FieldIR | undefined][] {
  const field = member.call ? undefined : declares.fields.find((f) => f.name === member.name);
  const type = expr.kind === "member" ? expr.memberType : field?.type;
  // A value object taken whole takes what it holds along.
  const inside = type
    ? insideValue({ name: member.name, type, optional: false } as FieldIR, ctx)
    : [];
  // An argument read off another row is that row's.
  const own = new Set([
    declares.name,
    ...(aggregate?.parts ?? []).map((x) => x.name),
    ...ctx.valueObjects.map((v) => v.name),
  ]);
  const read = [...[...labelOf(expr, scope).values()].map(tagged), ...inside];
  return [...new Map(read.map((of) => [keyOf(of), of] as const)).values()]
    .filter((of) => own.has(of.owner))
    .map((of) => [
      of,
      field && insideValue(field, ctx).some(same(of)) ? field : valueHolder(of, declares, ctx),
    ]);
}

/** Every member `e` reads off the rows a projection gathers. */
function readsOf(
  e: ExprIR,
  sources: readonly RowSource[],
  sourceAlias: string | undefined,
): SourceRead[] {
  const out: SourceRead[] = [];
  const from = sources.find((s) => s.role === "from");
  const rowOf = (x: ExprIR): RowSource | undefined => {
    if (x.kind === "this") return from;
    if (x.kind !== "ref") return undefined;
    return (
      sources.find((s) => s.role === "join" && s.alias === x.name) ??
      (x.name === sourceAlias ? from : undefined)
    );
  };
  const visit = (x: ExprIR, expr: ExprIR): void => {
    if (x.kind === "id" && from) {
      out.push({ source: from, member: { name: from.key, call: false }, expr });
      return;
    }
    if (x.kind === "ref" && x.refKind === "this-prop" && from) {
      out.push({ source: from, member: { name: x.name, call: false }, expr });
      return;
    }
    if (x.kind === "member" || x.kind === "method-call") {
      const source = rowOf(x.receiver);
      const call = x.kind === "method-call";
      if (source) out.push({ source, member: { name: x.member, call }, expr });
      else visit(x.receiver, expr);
      if (call) for (const a of x.args) visit(a, a);
      return;
    }
    walkExprChildren(x, { expr: (c) => visit(c, c) });
  };
  visit(e, e);
  return out;
}

// ── A row gathered from several ──────────────────────────────────────────────

/** One source row a query-time projection's row is made of, as its record
 *  names it. */
export interface GatheredRow {
  /** The join it is read through; undefined for the `from` row. */
  readonly alias?: string;
  readonly shape: ServedShape;
  /** The context whose observers see the aggregate's rows. */
  readonly context: BoundedContextIR;
  /** The members naming the row and, for a row of a tenant, the tenant. */
  readonly key: string;
  readonly tenant?: string | undefined;
  /** Whether `member` of the row can be empty. */
  readonly nullable: (member: string) => boolean;
  /** What the selects read off it. */
  readonly members: readonly JoinedMember[];
  /** What those members can disclose; `members` of each names them
   *  (`memberKey`). */
  readonly fields: readonly DisclosedField[];
  /** Whether the aggregate's own observers record it. */
  readonly recorded: boolean;
}

/** What one row of a query-time projection leaves in the trail. */
export interface GatheredRecord {
  /** Whether the observers of the projection's own context record its row. */
  readonly row: boolean;
  /** Each row it is made of that a record names or takes a disclosure from. */
  readonly sources: readonly GatheredRow[];
  /** What the select of each column reads: a hidden member hides the column. */
  readonly columns: readonly {
    readonly name: string;
    readonly reads: readonly { readonly alias?: string; readonly member: JoinedMember }[];
  }[];
}

/** The name a gathered row's member is listed under. */
export const memberKey = (m: JoinedMember): string => (m.call ? `${m.name}()` : m.name);

/** What a row of the query-time projection `p` of `host` records.  Undefined
 *  when nobody records it, when it sums up many rows, and when `p` answers its
 *  source's own rows (`select` left out): the aggregate's serializer names
 *  those. */
export function gatheredRecord(
  p: ProjectionIR,
  host: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): GatheredRecord | undefined {
  const selects = p.query?.selects;
  if (!selects || summarises(p)) return undefined;
  const all = rowSources(p, host, contexts);
  const scope = selectScope(p, host, contexts, all);
  const reads = selects.map((s) => ({
    name: s.field,
    reads: readsOf(s.expr, all, p.query?.sourceAlias),
  }));
  const seesOwn = (e: "read" | "disclose") =>
    readObserversAt(host, { kind: "projection", name: p.name }, e);
  const sources = all.map((source): GatheredRow => {
    const context = contexts.find((c) => c.name === source.context) ?? host;
    const { declares, aggregate } = source;
    const mine = reads.flatMap((c) => c.reads).filter((r) => r.source === source);
    const members = [...new Map(mine.map((r) => [memberKey(r.member), r.member])).values()];
    const carried: Carried = new Map();
    for (const read of mine)
      for (const [key, via] of readCarries(read, scope, context))
        carry(carried, key, memberKey(read.member), via ? { via } : {});
    const fields = disclosed(carried, [context]);
    const at = source.shape;
    const tenant = aggregate && auditRowTenant(aggregate);
    return {
      ...(source.role === "join" ? { alias: source.alias } : {}),
      shape: at,
      context,
      key: source.key,
      tenant: tenant?.kind === "self" ? source.key : tenant?.field,
      nullable: (member) => {
        if (member === source.key) return false;
        const f = declares.fields.find((x) => x.name === member);
        // Another database's read port empties what a mask hides.
        const masked = aggregate && readMasks(aggregate).some((m) => m.name === member);
        return at.kind === "projection" || f?.optional === true || masked === true;
      },
      members,
      fields,
      recorded:
        at.kind === "aggregate" &&
        members.length > 0 &&
        (readObserversAt(context, at, "read").length > 0 ||
          (fields.length > 0 && readObserversAt(context, at, "disclose").length > 0)),
    };
  });
  const row =
    seesOwn("read").length > 0 ||
    (seesOwn("disclose").length > 0 && sources.some((s) => s.fields.length > 0));
  if (!row && !sources.some((s) => s.recorded)) return undefined;
  return {
    row,
    sources,
    columns: reads.map((c) => ({
      name: c.name,
      reads: c.reads.map((r) => ({
        ...(r.source.role === "join" ? { alias: r.source.alias } : {}),
        member: r.member,
      })),
    })),
  };
}

/** The members of a joined row its record needs beside what the selects read:
 *  which row it is, whose, and whom the disclosed fields are about. */
export function recordMembers(row: GatheredRow): string[] {
  return [
    ...new Set([
      row.key,
      ...(row.tenant === undefined ? [] : [row.tenant]),
      ...row.fields.flatMap((f) =>
        f.subject?.kind === "field" ? [f.subject.through ?? f.subject.field] : [],
      ),
    ]),
  ];
}

// ── The fact ─────────────────────────────────────────────────────────────────

/** The declaration of a tagged field, where `via` is the field of the row that
 *  holds the value object it sits in.  A field a label names is declared
 *  somewhere: one that is not found would go unrecorded, so it throws. */
function declared(
  { owner, field: name }: FieldRef,
  via: FieldIR | undefined,
  contexts: readonly BoundedContextIR[],
): { field: FieldIR; subject: DataSubject | undefined } {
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
      ...ctx.events,
      ...ctx.projections.map((p) => ({ name: p.name, fields: p.stateFields })),
      ...ctx.workflows.map((w) => ({ name: w.name, fields: w.stateFields ?? [] })),
    ]) {
      const own = row.name === owner ? at(row.fields) : undefined;
      if (own) return { field: own, subject: dataSubject(own, row) };
    }
    const vo = ctx.valueObjects.find((v) => v.name === owner);
    const inner = vo && at(vo.fields);
    if (inner && !via) return { field: inner, subject: undefined };
    if (inner && via) {
      const holder = [
        ...ctx.aggregates,
        ...ctx.aggregates.flatMap((a) => a.parts.map((x) => ({ fields: x.fields, root: a }))),
        ...ctx.events,
        ...ctx.projections.map((p) => ({ fields: p.stateFields })),
        ...ctx.workflows.map((w) => ({ fields: w.stateFields ?? [] })),
      ].find((h) => h.fields.includes(via));
      return { field: inner, subject: holder && subjectInValue(inner, vo, via, holder) };
    }
  }
  throw new Error(`no context declares the tagged field '${name}' of '${owner}'`);
}

function disclosed(carried: Carried, contexts: readonly BoundedContextIR[]): DisclosedField[] {
  return [...carried.values()].map(({ of, members, manyRows, via }) => {
    const found = declared(of, via, contexts);
    return {
      ...of,
      tags: found.field.sensitivity ?? [],
      members: [...members],
      subject: found.subject,
      ...(manyRows ? { manyRows } : {}),
    };
  });
}

/** The concrete aggregates a row of `agg` can be: itself, or for an abstract
 *  base every aggregate that extends it, whose own response each row takes. */
export function concretes(agg: AggregateIR, ctx: BoundedContextIR): AggregateIR[] {
  if (!agg.isAbstract) return [agg];
  return ctx.aggregates
    .filter((a) => a.extendsAggregate === agg.name)
    .flatMap((a) => concretes(a, ctx));
}

/** What a stored `event` can disclose where a read shows it: its tagged fields, and
 *  those inside a value object it holds.  Each carries the event and the one member. */
const eventDisclosures = (event: EventIR, ctx: BoundedContextIR): DisclosedField[] =>
  forApiRead(event.fields).flatMap((f) => {
    const item = (owner: string, field: FieldIR, subject: DataSubject | undefined) => ({
      owner,
      field: field.name,
      tags: field.sensitivity ?? [],
      members: [f.name],
      subject,
      event: event.name,
    });
    return [
      ...(isTagged(f) ? [item(event.name, f, dataSubject(f, event))] : []),
      ...insideValue(f, ctx).map(({ owner, field }) => {
        const vo = findValueObjectInScope(ctx, owner);
        const inner = vo?.fields.find((x) => x.name === field);
        if (!vo || !inner)
          throw new Error(`context '${ctx.name}' reaches no value object '${owner}'`);
        return item(owner, inner, subjectInValue(inner, vo, f, event));
      }),
    ];
  });

/** What the stored events of `agg`'s stream can disclose. */
const streamDisclosures = (agg: AggregateIR, ctx: BoundedContextIR): DisclosedField[] =>
  (agg.appliers ?? []).flatMap((a) => {
    const event = ctx.events.find((e) => e.name === a.event);
    return event ? eventDisclosures(event, ctx) : [];
  });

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
        // What the event inside a row shows is its own point's (`deadLetter`).
        fields: storedEventField(a) ? [] : disclosed(carriedByRow(a, ctx), contexts),
      }));
    }
    case "eventStream": {
      const agg = ctx.aggregates.find((a) => a.name === point.aggregate);
      const fields = agg ? streamDisclosures(agg, ctx) : [];
      return [{ context: ctx.name, shape: { kind: "aggregate", name: point.aggregate }, fields }];
    }
    case "projectionRows": {
      const shape = { kind: "projection", name: point.projection } as const;
      return [
        { context: ctx.name, shape, fields: disclosed(carriedByState(shape, ctx), contexts) },
      ];
    }
    case "workflowInstance": {
      const shape = { kind: "workflow", name: point.workflow } as const;
      return [
        { context: ctx.name, shape, fields: disclosed(carriedByState(shape, ctx), contexts) },
      ];
    }
    // A push fires no read join point (`ENTRY_KINDS.realtimeEvents`).
    case "eventFrame":
      return [];
    case "deadLetter": {
      const event = ctx.events.find((e) => e.name === point.event);
      const shape = { kind: "aggregate", name: DEAD_LETTER } as const;
      return [{ context: ctx.name, shape, fields: event ? eventDisclosures(event, ctx) : [] }];
    }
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

/** What an observed row can disclose to the observers that see it. */
export interface RecordedRow {
  readonly fields: readonly DisclosedField[];
}

/** What a row of `agg` can disclose wherever it is served, and to whom it
 *  matters: undefined when no observer of its context records it. */
export const recordedRow = (agg: AggregateIR, ctx: BoundedContextIR): RecordedRow | undefined =>
  storedEventField(agg) === undefined
    ? recorded({ kind: "aggregate", name: agg.name }, carriedByRow(agg, ctx), ctx)
    : recordedFields(
        { kind: "aggregate", name: agg.name },
        ctx.events.flatMap((e) => eventDisclosures(e, ctx)),
        ctx,
      );

/** What a contained part of `agg` can disclose when a body answers it by itself:
 *  `row`, recorded as the aggregate's row it belongs to.  Undefined when nobody
 *  records the aggregate's rows.
 *
 *  `unnamed` says what a record could not name from the part alone: the
 *  aggregate's row, for a part some clause holds inside another part, or whom a field is about,
 *  where that is a reference of the aggregate (`loom.disclosure-unnamed`). */
export function recordedPart(
  part: EntityPartIR,
  agg: AggregateIR,
  ctx: BoundedContextIR,
): { readonly row: RecordedRow; readonly unnamed?: "row" | DisclosedField } | undefined {
  const row = recorded({ kind: "aggregate", name: agg.name }, carriedByEntity(part, agg, ctx), ctx);
  if (!row) return undefined;
  // The owner of such a part may be another part, whose id says nothing of the row.
  if (builtWithoutOwner(agg, part.name)) return { row, unnamed: "row" };
  const unnamed = row.fields.find((f) => {
    const s = f.subject;
    return (
      f.members.some((m) => m.includes(".")) ||
      s === undefined ||
      (s.kind === "field" && !part.fields.some((x) => x.name === (s.through ?? s.field)))
    );
  });
  return { row, ...(unnamed ? { unnamed } : {}) };
}

/** The entities the declared result of `h` names, a hand-written one's only when
 *  `written`. */
function answeredNames(
  h: BoundedContextIR["queryHandlers"][number] | BoundedContextIR["commandHandlers"][number],
  written = false,
): ReadonlySet<string> {
  const named = new Set<string>();
  const visit = (t: TypeIR): void => {
    if (t.kind === "optional") visit(t.inner);
    else if (t.kind === "array") visit(t.element);
    else if (t.kind === "genericInstance") visit(t.arg);
    else if (t.kind === "union") t.variants.forEach(visit);
    else if (t.kind === "entity") named.add(t.name);
  };
  if (h.returnType && !!h.extern === written) visit(h.returnType);
  return named;
}

/** Each query-time projection whose rows are recorded that a hand-written handler of
 *  `ctx` answers: a row it builds names no source row. */
export function writtenGatheredAnswers(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): { readonly handler: string; readonly projection: string }[] {
  const recordedRows = (p: ProjectionIR): boolean => {
    if (gatheredRecord(p, ctx, contexts)) return true;
    if (recordedState({ kind: "projection", name: p.name }, ctx)) return true;
    const source = ctx.aggregates.find((a) => a.name === p.query?.source);
    return !p.query?.selects?.length && !!source && recordedRow(source, ctx) !== undefined;
  };
  return [...ctx.queryHandlers, ...ctx.commandHandlers].flatMap((h) => {
    const named = answeredNames(h, true);
    return ctx.projections
      .filter((p) => isQueryTimeProjection(p) && named.has(p.name) && recordedRows(p))
      .map((p) => ({ handler: h.name, projection: p.name }));
  });
}

/** Each contained part a handler of `ctx` answers by itself. */
export function partAnswers(ctx: BoundedContextIR): {
  readonly handler: string;
  readonly part: EntityPartIR;
  readonly root: AggregateIR;
  /** The handler read the aggregate across tenants, and the part does not say
   *  whose it is. */
  readonly acrossTenants: boolean;
}[] {
  return [...ctx.queryHandlers, ...ctx.commandHandlers].flatMap((h) => {
    const named = answeredNames(h);
    const acrossTenants = answersAcrossTenants(h, ctx);
    return ctx.aggregates.flatMap((root) =>
      root.parts
        .filter(
          (p) =>
            named.has(p.name) || named.has(declaredResponseFor(ctx.payloads, p)?.name ?? p.name),
        )
        .map((part) => ({ handler: h.name, part, root, acrossTenants })),
    );
  });
}

/** The same of a folded projection's row or a workflow's instance. */
export const recordedState = (shape: StateShape, ctx: BoundedContextIR): RecordedRow | undefined =>
  recorded(shape, carriedByState(shape, ctx), ctx);

/** The same of `agg`'s stored events, each field with its `event`: they are recorded
 *  as the row whose stream they are. */
export const recordedStream = (agg: AggregateIR, ctx: BoundedContextIR): RecordedRow | undefined =>
  recordedFields({ kind: "aggregate", name: agg.name }, streamDisclosures(agg, ctx), ctx);

const recorded = (
  shape: ServedShape,
  carried: Carried,
  ctx: BoundedContextIR,
): RecordedRow | undefined => recordedFields(shape, disclosed(carried, [ctx]), ctx);

function recordedFields(
  shape: ServedShape,
  all: readonly DisclosedField[],
  ctx: BoundedContextIR,
): RecordedRow | undefined {
  const onDisclose = readObserversAt(ctx, shape, "disclose");
  const fields = all.filter((f) =>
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
export function copiedDisclosures(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): CopiedDisclosure[] {
  const out = new Map<string, CopiedDisclosure>();
  for (const a of labelledAnswers(ctx, followTags(ctx, contexts))) {
    const of = tagged(a.from);
    const found = declared(of, undefined, homesOf(of.owner, ctx, contexts));
    out.set(`${a.unit}<${a.via}`, { unit: a.unit, ...of, tags: found.field.sensitivity ?? [] });
  }
  return [...out.values()];
}
