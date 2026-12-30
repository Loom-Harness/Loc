// Read audit on node (`observe onRead | onDisclose`).
//
// The serializer of an observed aggregate names the row it serializes, with the
// tagged values that passed their masks:
//
//   export function visitWire(root: Visit, currentUser: User | null, served: ServedRows) {
//     const body = wire({ … });
//     served.add(recordWardsReads, { shape: "Visit", id: root.id, … });
//     return body;
//   }
//
// Only `recordingReads` hands out a `ServedRows` (`kit/node/platform/recording-reads.ts`),
// so an exit that answers the row wraps its serializer call in one
// (`recordedAnswer`), and one that does not fails `tsc`.  What the observers
// write is one function per context, `<context>/read-recorder.ts`.
//
// What an answer can disclose, and whose data it is, is the plan's
// (`src/ir/plan/disclosures.ts`).  Whether a field was disclosed is its mask's
// answer, asked as the serializer asks it (`maskPasses`), never the value's: an
// empty field that passed its mask tells the reader there is nothing.

import { auditRowTenant } from "../../ir/plan/audit-snapshot.js";
import { isChangeAudited } from "../../ir/plan/change-audit.js";
import {
  concretes,
  type DataSubject,
  type DisclosedField,
  type GatheredRecord,
  type GatheredRow,
  memberKey,
  type RecordedRow,
  recordedPart,
  recordedRow,
  recordedState,
  recordedStream,
  type StateShape,
} from "../../ir/plan/disclosures.js";
import { eventPayloadMasks } from "../../ir/plan/mask-points.js";
import {
  hasReadObservers,
  type ReadObserverReach,
  readObserverAppendTargets,
  readObserverReach,
} from "../../ir/plan/read-observers.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedBoundedContextIR,
  EntityPartIR,
  EventIR,
  ExprIR,
  FieldIR,
  ReadObserverIR,
} from "../../ir/types/loom-ir.js";
import { exprUsesCurrentUser, stmtUsesCurrentUser } from "../../ir/types/loom-ir.js";
import { eventKey } from "../../ir/util/event-key.js";
import {
  responseMaskPlan,
  responseWireFor,
  type WireMaskPlan,
} from "../../ir/util/response-wire.js";
import { tenantField } from "../../ir/util/tenant-field.js";
import { walkStmtsDeep } from "../../ir/util/walk.js";
import { storedEventField } from "../../util/builtin-aggregates.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { lines } from "../../util/code-builder.js";
import { nestedKey, upperFirst } from "../../util/naming.js";
import { ref } from "../_imports/symbol.js";
import { refType, tsNamed } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { appendedRowsType, appendedWriteLines } from "./emit/observe.js";
import { aggregateModule, barrel, contextModules, NODE_MODULES, obsModule } from "./layout.js";
import { STORE_WORK } from "./open-repository.js";
import { OBSERVED_CALLER } from "./render-expr.js";
import { domainTypeRef, renderModuleExpr } from "./render-module-expr.js";
import { OBSERVER_APPENDED, renderTsStatements } from "./render-stmt.js";
import { maskPasses } from "./repository-wire-builder.js";
import { T, TT } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;
const kit = (name: string): string => ref(tsNamed(NODE_MODULES.recordingReads, name));
const kitType = (name: string): string => refType(tsNamed(NODE_MODULES.recordingReads, name));

/** The serializer's parameter, and what an exit binds for it. */
const SERVED = "__served";

/** Whether the history route of `agg` records what it shows. */
export const recordsHistory = (agg: AggregateIR, ctx: BoundedContextIR): boolean =>
  isChangeAudited(agg) && recordsRow(agg, ctx);

/** Whether the serializer of `part`, answered by itself, takes the rows its
 *  answer holds. */
export const recordsPart = (part: EntityPartIR, agg: AggregateIR, ctx: BoundedContextIR): boolean =>
  hasReadObservers(ctx) && recordedPart(part, agg, ctx) !== undefined;

/** The statement that names the row of `agg` the part `at` belongs to. */
export function servedPartLines(
  part: EntityPartIR,
  agg: AggregateIR,
  ctx: BoundedContextIR,
  plan: WireMaskPlan | undefined,
  at: string,
): string[] {
  const found = recordedPart(part, agg, ctx);
  if (!found) return [];
  const tenant = auditRowTenant(agg);
  const root = `${at}.parentId as string`;
  const self = `[${JSON.stringify(agg.name)}, ${root}]`;
  const of = (f: DisclosedField): string =>
    subjectOf(f, self, inObject(at), (m) => optionalIn(part, m));
  return addRow(ctx, {
    shape: JSON.stringify(agg.name),
    id: root,
    fields: responseWireFor(ctx.payloads, part).map(({ name }) =>
      unlessHidden(name, plan, JSON.stringify(name)),
    ),
    disclosed: found.row.fields.flatMap((f) =>
      f.members.map((m) => unlessHidden(m, plan, disclosedItem(f, of(f)))),
    ),
    // The part carries no tenant: its entry takes the reader's, whose row it is
    // (`loom.disclosure-unnamed#part-tenant` refuses a read across tenants).
    tenant: tenant?.kind === "self" ? root : undefined,
  });
}

/** Whether the serializer of `agg` takes the rows its answer holds.  That of an
 *  abstract base hands its row to the concrete's. */
export const recordsRow = (agg: AggregateIR, ctx: BoundedContextIR): boolean =>
  hasReadObservers(ctx) &&
  (agg.isAbstract
    ? concretes(agg, ctx).some((c) => recordsRow(c, ctx))
    : recordedRow(agg, ctx) !== undefined);

const recorderName = (ctx: string): string => `record${upperFirst(ctx)}Reads`;

// ---------------------------------------------------------------------------
// The serializer's half
// ---------------------------------------------------------------------------

/** `, served: ServedRows` for the serializer of an observed aggregate. */
export const servedParam = (): string => `, ${SERVED}: ${kitType("ServedRows")}`;

/** The statement that names the row `root`, serialized as `body`. */
export function servedRowLines(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  /** The serializer's parameter. */
  root: string,
): string[] {
  const row = recordedRow(agg, ctx);
  if (!row) return [];
  const letter = storedEventField(agg);
  if (letter !== undefined)
    return servedLetterLines(agg, ctx, row, `${root}.${N.prop(letter)}`, root);
  const tenant = auditRowTenant(agg);
  const plan = responseMaskPlan(ctx.payloads, agg, agg.parts);
  const disclosed = row.fields.flatMap((f) =>
    f.members.map((m) => disclosure(f, m, agg, plan, root)),
  );
  const fields = responseWireFor(ctx.payloads, agg).map(({ name }) =>
    unlessHidden(name, plan, JSON.stringify(name)),
  );
  return addRow(ctx, {
    shape: JSON.stringify(agg.name),
    id: `${root}.id as string`,
    fields,
    disclosed,
    tenant:
      tenant &&
      (tenant.kind === "self" ? `${root}.id as string` : `${root}.${N.prop(tenant.field)}`),
  });
}

/** The statements that name a dead letter `root` for the tagged fields its `payload`
 *  shows.  The read has redacted that already: a value still there was shown, and one
 *  that is not counts where the caller passes its mask, as an empty field does. */
function servedLetterLines(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  row: RecordedRow,
  payload: string,
  root: string,
): string[] {
  const id = `${root}.id as string`;
  const self = `[${JSON.stringify(agg.name)}, ${id}]`;
  const masks = eventPayloadMasks(ctx);
  const maskOf = (f: DisclosedField): ExprIR | undefined =>
    masks.find((m) => m.event === f.event)?.fields.find((x) => x.name === f.members[0])?.pred;
  const tenant = auditRowTenant(agg);
  const usesCaller = row.fields.some((f) => maskOf(f) !== undefined);
  return [
    `  const event = ${payload} as Readonly<Record<string, unknown>>;`,
    ...(usesCaller
      ? [
          `  const currentUser = ${ref(tsNamed(NODE_MODULES.maskedPayload, "viewerOf"))}<${TT.User}>(${payload});`,
        ]
      : []),
    ...addRow(ctx, {
      shape: JSON.stringify(agg.name),
      id,
      fields: responseWireFor(ctx.payloads, agg).map((f) => JSON.stringify(f.name)),
      disclosed: row.fields.map((f) => {
        const mask = maskOf(f);
        const shown = mask ? ` && (event.${f.members[0]} != null || (${maskPasses(mask)}))` : "";
        return where(
          `event.type === ${JSON.stringify(eventKey(ctx.name, f.event!))}${shown}`,
          disclosedItem(
            f,
            subjectOf(
              f,
              self,
              (m) =>
                m.through === undefined
                  ? `event.${m.field}`
                  : `(event.${m.through} as Record<string, unknown> | null)?.${m.field}`,
              () => true,
            ),
          ),
        );
      }),
      tenant: tenant?.kind === "column" ? `${root}.${N.prop(tenant.field)}` : undefined,
    }),
  ];
}

/** The parts of one `ServedRow`, as expressions. */
interface RowParts {
  /** The name of what the row is served as. */
  readonly shape: string;
  readonly id: string;
  readonly fields: readonly string[];
  readonly disclosed: readonly string[];
  readonly tenant?: string | undefined;
}

/** The statement naming a row the observers of `ctx` see. */
function addRow(ctx: BoundedContextIR, r: RowParts): string[] {
  return [
    `  ${SERVED}.add(${ref(tsNamed(contextModules(ctx.name).readRecorder, recorderName(ctx.name)))}, {`,
    `    shape: ${r.shape},`,
    `    id: ${r.id},`,
    `    fields: [${r.fields.join(", ")}],`,
    `    disclosed: [${r.disclosed.length > 0 ? `\n${r.disclosed.map((d) => `      ${d},\n`).join("")}    ` : ""}],`,
    ...(r.tenant === undefined ? [] : [`    tenant: ${r.tenant},`]),
    "  });",
  ];
}

const disclosedItem = (f: DisclosedField, of: string): string =>
  `${kit("disclosed")}(${JSON.stringify(f.field)}, ${JSON.stringify(f.tags)}, ${of})`;

type SubjectMember = Extract<DataSubject, { kind: "field" }>;

/** Where a row held as an object keeps the reference `m`. */
const inObject =
  (row: string) =>
  (m: SubjectMember): string =>
    m.through === undefined
      ? `${row}.${N.prop(m.field)}`
      : `${row}.${N.prop(m.through)}?.${N.prop(m.field)}`;

/** Whether `holder` can hold nothing at `m`. */
const optionalIn = (
  holder: { readonly fields: readonly FieldIR[] },
  { field, through }: SubjectMember,
): boolean =>
  through !== undefined || holder.fields.find((x) => x.name === field)?.optional === true;

/** Whom `f` is about, `["Patient", id]`: the row its reference names, else
 *  `self`, the row that holds it.  A reference that names nobody leaves `self`. */
function subjectOf(
  f: DisclosedField,
  self: string,
  at: (m: SubjectMember) => string,
  canBeEmpty: (m: SubjectMember) => boolean,
): string {
  if (f.subject?.kind !== "field") return self;
  const id = at(f.subject);
  const named = `[${JSON.stringify(f.subject.type)}, ${id} as string]`;
  return canBeEmpty(f.subject) || f.subject.through !== undefined
    ? `${id} == null ? ${self} : ${named}`
    : named;
}

/** The list element `item`, present where the mask on `name` lets the caller
 *  read it. */
function unlessHidden(name: string, plan: WireMaskPlan | undefined, item: string): string {
  const mask = plan?.fields.find((f) => f.name === name);
  return mask ? where(maskPasses(mask.pred), item) : item;
}

/** The list element `item`, present where `test` holds. */
const where = (test: string | undefined, item: string): string =>
  test === undefined ? item : `...(${test} ? [${item}] : [])`;

// ---------------------------------------------------------------------------
// A row's history: the versions its trail kept
// ---------------------------------------------------------------------------

/** The statements naming the row to the answer that holds one entry of its
 *  history, the changes read off the kept version pair `row`.  A field counts
 *  where the entry shows a change of it.  The trail is shown as recorded, so no
 *  mask is asked, and whom a value is about is what each version says: the row
 *  may have moved to another person since.  Read in the entry's serializer, over
 *  its `row`, its `changes` and the row as it is, `current`. */
export function servedHistoryLines(agg: AggregateIR, ctx: BoundedContextIR): string[] {
  const found = recordsRow(agg, ctx) ? recordedRow(agg, ctx) : undefined;
  if (!found) return [];
  const tenant = auditRowTenant(agg);
  const shown = found.fields.flatMap((f) =>
    f.members.map((m) =>
      where(
        `changed.includes(${JSON.stringify(m.split(".")[0])})`,
        disclosure(f, m, agg, undefined, "version", true),
      ),
    ),
  );
  return [
    "const changed = changes.map((c) => c.field);",
    "for (const version of [row.before, row.after] as (typeof current | null)[]) {",
    "  if (version == null) continue;",
    ...addRow(ctx, {
      shape: JSON.stringify(agg.name),
      id: "current.id as string",
      fields: ["...changed"],
      disclosed: shown,
      tenant:
        tenant &&
        (tenant.kind === "self" ? "current.id as string" : `current.${N.prop(tenant.field)}`),
    }),
    "}",
  ];
}

// ---------------------------------------------------------------------------
// A stored event: part of the row whose stream it is
// ---------------------------------------------------------------------------

/** How the serializer of a stored event reads it. */
export interface EventAccess {
  /** The parameters holding the event and the row whose stream it is. */
  readonly event: string;
  readonly row: string;
  readonly passes: (field: string) => string | undefined;
}

/** The statement naming the row of `agg` the stored `event` belongs to. */
export function servedEventLines(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  event: EventIR,
  fields: readonly string[],
  at: EventAccess,
): string[] {
  const row = recordedStream(agg, ctx);
  if (!row) return [];
  const id = `${at.row}.id as string`;
  const self = `[${JSON.stringify(agg.name)}, ${id}]`;
  const of = (f: DisclosedField): string =>
    subjectOf(f, self, inObject(at.event), (m) => optionalIn(event, m));
  const tenant = auditRowTenant(agg);
  return addRow(ctx, {
    shape: JSON.stringify(agg.name),
    id,
    fields: fields.map((f) => where(at.passes(f), JSON.stringify(f))),
    disclosed: row.fields
      .filter((f) => f.event === event.name)
      .map((f) => where(at.passes(f.members[0]!), disclosedItem(f, of(f)))),
    tenant: tenant && (tenant.kind === "self" ? id : `${at.row}.${N.prop(tenant.field)}`),
  });
}

// ---------------------------------------------------------------------------
// A row of kept state: a folded projection's, a workflow's instance
// ---------------------------------------------------------------------------

/** Whether the rows of `shape` are recorded.  `ctx` declares it. */
export const recordsState = (shape: StateShape, ctx: BoundedContextIR): boolean =>
  hasReadObservers(ctx) && recordedState(shape, ctx) !== undefined;

/** How the serializer of a kept row reads it. */
export interface StateRowAccess {
  /** The serializer's parameter. */
  readonly row: string;
  /** The member holding its key. */
  readonly key: string;
  /** The tenant it belongs to, as an expression. */
  readonly tenant?: string | undefined;
  /** The fields it serves. */
  readonly fields: readonly string[];
  /** What lets the caller read `field`, or undefined when everyone may. */
  readonly passes: (field: string) => string | undefined;
  /** Whether the stored `field` can be empty. */
  readonly nullable: (field: string) => boolean;
  /** The row is in domain form: a value object is one member, not its columns. */
  readonly inDomain?: true;
}

/** The statement that names one row of `shape`. */
export function servedStateLines(
  shape: StateShape,
  ctx: BoundedContextIR,
  at: StateRowAccess,
): string[] {
  const row = recordedState(shape, ctx);
  if (!row) return [];
  const self = `[${JSON.stringify(shape.name)}, ${at.row}.${at.key}]`;
  // A stored value object is its leaf columns.
  const column = (m: SubjectMember): string =>
    at.inDomain
      ? inObject(at.row)(m)
      : `${at.row}.${m.through === undefined ? m.field : nestedKey(m.through, m.field)}`;
  const of = (f: DisclosedField): string =>
    subjectOf(f, self, column, (m) => at.nullable(m.through ?? m.field));
  return addRow(ctx, {
    shape: JSON.stringify(shape.name),
    id: `${at.row}.${at.key}`,
    fields: at.fields.map((f) => where(at.passes(f), JSON.stringify(f))),
    disclosed: row.fields.flatMap((f) =>
      f.members.map((m) => where(at.passes(m), disclosedItem(f, of(f)))),
    ),
    tenant: at.tenant,
  });
}

/** What the served member `member` of `root` discloses of `f`, as elements of a
 *  list: one per row of a contained part on the way. */
function disclosure(
  f: DisclosedField,
  member: string,
  agg: AggregateIR,
  plan: WireMaskPlan | undefined,
  root: string,
  /** `root` is a version kept by the trail: it can predate any field. */
  kept = false,
): string {
  const steps = member.split(".");
  const leaf = steps.pop()!;
  const spell = (
    row: string,
    holder: AggregateIR | EntityPartIR,
    masks: WireMaskPlan | undefined,
    rest: readonly string[],
  ): string => {
    const [step, ...more] = rest;
    if (step === undefined) {
      const of = subject(f, row, holder, agg, root, kept);
      return unlessHidden(leaf, masks, disclosedItem(f, of));
    }
    const c = holder.contains.find((x) => x.name === step);
    const part = agg.parts.find((p) => p.name === c?.partName);
    if (!c || !part) throw new Error(`internal: '${agg.name}' serves no part at '${member}'`);
    const at = `${row}.${N.prop(step)}`;
    const below = masks?.nested.find((n) => n.name === step)?.plan;
    if (!c.collection) return `...(${at} == null ? [] : [${spell(at, part, below, more)}])`;
    const each = `p${steps.length - rest.length}`;
    return `...${kept ? `(${at} ?? [])` : at}.flatMap((${each}) => [${spell(each, part, below, more)}])`;
  };
  return spell(root, agg, plan, steps);
}

/** `["Patient", id]`: the row the value is about.  A reference that names nobody
 *  leaves the row that holds the value. */
function subject(
  f: DisclosedField,
  row: string,
  holder: AggregateIR | EntityPartIR,
  agg: AggregateIR,
  root: string,
  kept: boolean,
): string {
  const self = `[${JSON.stringify(agg.name)}, ${root}.id as string]`;
  // `of <field>` on a part can name a reference of the aggregate.
  const own = (m: SubjectMember): boolean =>
    holder.fields.some((x) => x.name === (m.through ?? m.field));
  return subjectOf(
    f,
    self,
    (m) => inObject(own(m) ? row : root)(m),
    (m) => kept || optionalIn(own(m) ? holder : agg, m),
  );
}

// ---------------------------------------------------------------------------
// A row gathered from several: a query-time projection's
// ---------------------------------------------------------------------------

/** How the serializer of a gathered row reads one of the rows it is made of. */
export interface GatheredAccess {
  /** The serializer's parameter. */
  readonly row: string;
  /** The parameter saying whether the caller sees a masked member
   *  (`memberKey`), or undefined when everyone does. */
  readonly sees: (member: string) => string | undefined;
  /** The expression naming the concrete a row of an abstract base is, where the
   *  row is not an instance of it. */
  readonly concrete?: string;
}

/** The statements that name one row of the query-time projection `name` of
 *  `host`, and each row it is made of that its own context records. */
export function servedGatheredLines(
  name: string,
  host: BoundedContextIR,
  record: GatheredRecord,
  at: (alias: string | undefined) => GatheredAccess,
): string[] {
  const from = record.sources.find((s) => s.alias === undefined);
  if (!from) throw new Error(`internal: projection '${name}' records a row of no source`);
  const id = (s: GatheredRow): string => `${at(s.alias).row}.${N.prop(s.key)} as string`;
  const tenant = (s: GatheredRow): string | undefined =>
    s.tenant && `${at(s.alias).row}.${N.prop(s.tenant)}`;
  const shape = (s: GatheredRow): string => shapeOf(s, at(s.alias));
  const items = (s: GatheredRow, present: readonly string[]): string[] =>
    s.fields.flatMap((f) =>
      f.members.map((m) => {
        const sees = at(s.alias).sees(m);
        const tests = [...present, ...(sees ? [sees] : [])];
        return where(
          tests.length > 0 ? tests.join(" && ") : undefined,
          disclosedItem(f, gatheredSubject(f, s, at(s.alias).row, shape(s), id(s))),
        );
      }),
    );
  const own = !record.row
    ? []
    : addRow(host, {
        shape: JSON.stringify(name),
        id: id(from),
        fields: record.columns.map((c) => {
          const sees = c.reads.flatMap((r) => at(r.alias).sees(memberKey(r.member)) ?? []);
          return where(
            sees.length > 0 ? [...new Set(sees)].join(" && ") : undefined,
            JSON.stringify(c.name),
          );
        }),
        disclosed: record.sources.flatMap((s) =>
          items(s, s.alias === undefined ? [] : [`${at(s.alias).row} !== undefined`]),
        ),
        tenant: tenant(from),
      });
  return [
    ...own,
    ...record.sources
      .filter((s) => s.recorded)
      .flatMap((s) => {
        const lines = addRow(s.context, {
          shape: shape(s),
          id: id(s),
          fields: s.members.map((m) =>
            where(at(s.alias).sees(memberKey(m)), JSON.stringify(m.name)),
          ),
          disclosed: items(s, []),
          tenant: tenant(s),
        });
        if (s.alias === undefined) return lines;
        return [`  if (${at(s.alias).row} !== undefined) {`, ...lines.map((l) => `  ${l}`), "  }"];
      }),
  ];
}

/** The name a gathered row is served as: for one of an abstract base, that of
 *  the concrete it is. */
function shapeOf(s: GatheredRow, at: GatheredAccess): string {
  const base = s.context.aggregates.find((a) => a.name === s.shape.name);
  if (s.shape.kind !== "aggregate" || !base?.isAbstract) return JSON.stringify(s.shape.name);
  return at.concrete ?? concreteName(base, s.context, at.row);
}

/** The expression naming the concrete of `base` that `row` is an instance of. */
export function concreteName(base: AggregateIR, ctx: BoundedContextIR, row: string): string {
  const [last, ...others] = concretes(base, ctx).reverse();
  if (!last) return JSON.stringify(base.name);
  return others.reduce(
    (rest, c) =>
      `${row} instanceof ${ref(tsNamed(aggregateModule(c.name), c.name))} ? ${JSON.stringify(c.name)} : ${rest}`,
    JSON.stringify(last.name),
  );
}

function gatheredSubject(
  f: DisclosedField,
  s: GatheredRow,
  row: string,
  shape: string,
  id: string,
): string {
  return subjectOf(f, `[${shape}, ${id}]`, inObject(row), (m) => s.nullable(m.through ?? m.field));
}

/** The statement that names `row`, a row of `source` served with `fields` as one
 *  of the shape `shape`.  None of the fields is tagged: a projection that
 *  selects nothing serves no masked field (`loom.mask-flow`), and a tagged one
 *  is masked. */
export function servedSourceRowLines(
  /** An expression. */
  shape: string,
  ctx: BoundedContextIR,
  source: AggregateIR,
  row: string,
  fields: readonly string[],
): string[] {
  const tenant = auditRowTenant(source);
  return addRow(ctx, {
    shape,
    id: `${row}.id as string`,
    fields: fields.map((f) => JSON.stringify(f)),
    disclosed: [],
    tenant:
      tenant && (tenant.kind === "self" ? `${row}.id as string` : `${row}.${N.prop(tenant.field)}`),
  });
}

/** The serializer's parameter as a name and a type. */
export const servedRowArg = (): { name: string; type: string; value: string } => ({
  name: SERVED,
  type: kitType("ServedRows"),
  value: SERVED,
});

/** `read`, a serialized value whose serializers name the rows it holds, kept
 *  until the caller says whether it answers them. */
export const heldRead = (read: string): string => `${kit("heldRows")}((${SERVED}) => ${read})`;

/** The held rows `held`, answered. */
export const answerHeld = (held: string): string => `${held}.answer(${SERVED})`;

/** The held rows `held`, for a body that hands none of them on. */
export const readHeld = (held: string): string => `${held}.unanswered()`;

// ---------------------------------------------------------------------------
// The exit's half
// ---------------------------------------------------------------------------

/** The serializer's argument at an exit. */
export const servedArg = `, ${SERVED}`;

/** Whether `answer`, a serialized value, names rows that are recorded. */
export const namesServedRows = (answer: string): boolean =>
  new RegExp(`\\b${SERVED}\\b`).test(answer);

/** `answer`, a value whose serializers name the rows it holds, recorded on `work`
 *  before it is handed on: with the body's own writes, where it holds a transaction.
 *  An answer that names none stays as it is. */
export function recordedAnswer(answer: string, name: string, work: string): string {
  if (!namesServedRows(answer)) return answer;
  return `await ${kit("recordingReads")}(${work}, ${JSON.stringify(name)}, async (${SERVED}) => ${answer})`;
}

// ---------------------------------------------------------------------------
// The recorder
// ---------------------------------------------------------------------------

const RAISED = "raised";
const READER = "reader";

/** `<context>/read-recorder.ts`: what the read observers of `ctx` write for the
 *  rows of one answer, or null when it has none.  `auth`: the deployable signs
 *  callers in, so a read can have no person behind it. */
export function renderReadRecorder(
  ctx: EnrichedBoundedContextIR,
  auth: boolean,
  /** The context's database, on a deployable with several: a read of another
   *  database can serve this context's rows, and their entries belong here. */
  database?: string,
): string | null {
  if (!hasReadObservers(ctx)) return null;
  const reach = readObserverReach(ctx);
  const observers = reach.map((r) => r.observer);
  const targets = [...new Set(observers.flatMap(readObserverAppendTargets))];
  const usesUser = observers.some(
    (o) => (o.guard ? exprUsesCurrentUser(o.guard) : false) || o.body.some(stmtUsesCurrentUser),
  );
  const raises = observers.some(emits);
  // Under a tenancy an entry belongs to the tenant whose row it is about.  A row that
  // names none is one of the reader's own.
  const owner = ctx.aggregates.some(
    (a) => a.name === AUDIT_ENTRY_AGGREGATE && tenantField(a) !== undefined,
  )
    ? `row.tenant ?? work.caller.tenant ?? null`
    : undefined;
  const rowType = appendedRowsType(targets, ctx);
  const command = (name: string): string => ref(tsNamed(obsModule("command"), name));
  // The copy an entry keeps names the person, not the principal a block runs as.
  const copy = `${command("callerCopy")}(${OBSERVED_CALLER})`;
  const body = reach
    .flatMap((r) => observerLines(r, owner))
    .map((l) => (auth ? l.replaceAll(copy, READER) : l))
    .map((l) => (l === "" ? l : `    ${l}`));
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    "",
    "/** What the context's read observers write for the rows of one answer, before",
    " *  the answer goes out. */",
    `export const ${recorderName(ctx.name)}: ${kitType("Recorder")} = (at, name, rows) =>`,
    `  ${command("runRead")}(name, async () => {`,
    `    const work = (at as ${STORE_WORK})${database === undefined ? "" : `.on(${JSON.stringify(database)})`};`,
    ...(auth
      ? [
          "    // A read with nobody behind it (a reaction, a fold) discloses nothing to anyone.",
          `    const ${READER} = ${command("readerCopy")}(work.caller);`,
          `    if (${READER} === undefined) return;`,
        ]
      : []),
    ...(body.some((l) => l.includes(OBSERVED_CALLER))
      ? [`    const ${OBSERVED_CALLER} = work.caller;`]
      : []),
    ...(usesUser ? [`    const currentUser = ${T.userOf}(work.caller);`] : []),
    ...(rowType ? [`    const ${OBSERVER_APPENDED}: ${rowType}[] = [];`] : []),
    ...(raises
      ? [`    const ${RAISED}: ${refType(tsNamed(barrel("events"), "DomainEvent"))}[] = [];`]
      : []),
    "    for (const row of rows) {",
    ...body.map((l) => (l === "" ? l : `  ${l}`)),
    "    }",
    ...writeLines(targets, raises, ctx),
    "  });",
    "",
  );
}

/** Whether an observer raises an event. */
function emits(o: ReadObserverIR): boolean {
  let found = false;
  for (const s of o.body)
    walkStmtsDeep(s, (x) => {
      if (x.kind === "emit") found = true;
    });
  return found;
}

function observerLines(
  { observer, event, shapes, except }: ReadObserverReach,
  owner: string | undefined,
): string[] {
  const stmts = renderTsStatements(
    observer.body,
    false,
    { emitTrace: false, aggregate: "", op: "", raised: RAISED },
    { thisName: "this", typeName: domainTypeRef },
    owner,
  ).replace(/^ {4}/gm, "  ");
  const guarded = observer.guard
    ? [`  if (${guardOf(observer.guard)}) {`, stmts.replace(/^/gm, "  "), "  }"]
    : [stmts];
  const head =
    event === "read"
      ? "{\n  const served = row;"
      : `for (const group of ${kit("bySubject")}(row${observer.tags ? `, ${JSON.stringify(observer.tags)}` : ""})) {\n  const served = { shape: row.shape, id: row.id, ...group };`;
  const only =
    shapes === "every"
      ? except.length > 0
        ? `if (${except.map((s) => `row.shape !== ${JSON.stringify(s)}`).join(" && ")}) `
        : ""
      : `if (${shapes.map((s) => `row.shape === ${JSON.stringify(s)}`).join(" || ")}) `;
  return [`${only}${head}`, ...guarded, "}"].join("\n").split("\n");
}

const guardOf = (e: ExprIR): string => renderModuleExpr(e, { thisName: "this" });

/** The write of what the observers left, and the events that go with it.  The request
 *  that read may only read, so it is not written in its transaction. */
function writeLines(
  targets: readonly string[],
  raises: boolean,
  ctx: EnrichedBoundedContextIR,
): string[] {
  const rows =
    targets.length === 0
      ? []
      : appendedWriteLines(targets, ctx, `read observer of ${ctx.name}`, OBSERVER_APPENDED);
  return [
    "    await work.recording(async (work) => {",
    ...rows.map((l) => `      ${l}`),
    ...(raises ? [`      await work.raise(${T.raisedBy}(work.caller, ${RAISED}));`] : []),
    "    });",
  ];
}
