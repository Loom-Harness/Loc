// What a body leaves of a masked value where somebody else reads it: a stored
// field, an event, or something outside the model.
//
// The present caller's right to a masked value says nothing of the next reader,
// so no `requires` admits one of these.  A value is accepted only where the
// field that takes it carries at least the same masks, or where it is written
// `exposed(…)`, which accepts that one exit and warns on every build.
//
// `mask-answers.ts` is the other half: what the present caller is answered.

import {
  conjunctsOf,
  exprKey,
  type FieldRef,
  followFold,
  followStores,
  type HiddenMember,
  hiddenMember,
  type Label,
  type MaskStore,
  NOBODY,
  partMemberKey,
  revealsToNobody,
} from "../enrich/mask-flow.js";
import {
  acceptedChoices,
  existsReadGates,
  exposedLookups,
  readGatesOf,
} from "../enrich/mask-gates.js";
import type {
  ApplyIR,
  BoundedContextIR,
  ExprIR,
  FieldIR,
  LoomModel,
  StmtIR,
  SystemIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { loweredProjectionOn } from "../types/lowered.js";
import type { OriginRef } from "../types/origin.js";
import { type Body, type BodyKind, eachContextBody } from "../util/bodies.js";
import { claimsOf } from "../util/caller-claims.js";
import { realtimeEventTypes } from "../util/channels.js";
import { eventKey, type HeardEvent, heardKey } from "../util/event-key.js";
import { eventsNamed } from "../util/events-named.js";
import { fieldMask } from "../util/mask-of.js";
import { forEachContextExpr } from "../util/model-exprs.js";
import { walkStmtsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import { isNeverRead } from "../util/wire-access.js";
import { brokerChannelBindings } from "./channel-bindings.js";
import { secretFilters } from "./mask-filters.js";
import { maskedRefusals } from "./mask-refusals.js";
import { type MaskScope, maskScope } from "./mask-scope.js";
import { projectionMaskReads } from "./projection-mask-reads.js";
import { maskedRowPredicates } from "./row-predicate-masks.js";
import { untaggedCopies } from "./sensitive-copies.js";
import { sensitiveValues } from "./sensitive-values.js";
import { deadLetterEvents } from "./served-rows.js";
import { recordsRows } from "./snapshot.js";

/** `log`: the text of a hand-written `inspect`, which every log line and
 *  exception of the row prints, with no caller to ask. */
type Exit = MaskStore["exit"] | "log";

/** Whether an exit can take a masked value: a declared field may carry the
 *  masks itself; nothing outside the model, and no command, can. */
const TAKES: Record<Exit, "field" | "nothing"> = {
  field: "field",
  newRow: "field",
  state: "field",
  event: "field",
  send: "nothing",
  resource: "nothing",
  remoteApi: "nothing",
  port: "nothing",
  log: "nothing",
};

/** One masked value left where a reader its mask refuses can read it. */
export interface MaskedStore {
  exit: Exit;
  /** The body that writes it. */
  unit: string;
  /** What takes it: `<Entity>.<field>`, or the outside name. */
  target: string;
  /** `<Entity>.<member>` of the masked field it was computed from. */
  via: string;
  /** The target is a declared field, which could carry the mask itself. */
  carriable: boolean;
  /** The field is a `secret`: only another one may take the value. */
  secret: boolean;
}

/** One `exposed(…)` as written. */
export interface Exposure {
  /** Where it is written, as a diagnostic names it. */
  source: string;
  /** The masked fields it accepts the exit of; empty when it waives none and
   *  no other rule asks for it. */
  waives: readonly string[];
  /** The read-gated aggregates it lets a read tell a row of. */
  rows: readonly string[];
  /** It answers a rule about the field that takes the value (an event log, a
   *  broker), whatever the value was computed from. */
  asked: boolean;
  /** The masked fields it lets the caller choose a write of. */
  chosen: readonly string[];
  origin?: OriginRef;
}

const FOLLOWED = "followed";
const NO_WRITE = "writes nothing";
const WITH_ITS_BODY = "read with the body it guards";
const LISTED_AGAIN = "listed again under the entry point that declares it";
const NOT_AT_RUN_TIME = "runs in no request";
const MIGRATION = "a migration declares it, outside every context (`migrationCopies`)";
const BROWSER = "the browser holds only responses already redacted";
const SERVED_NAMES = "reads `served`, which names a row and its fields and holds no value of them";

/** Whether a body of each kind can leave a value for somebody else.  Total
 *  over the kinds, so a new kind of body says which it is. */
const STORES: Record<BodyKind, typeof FOLLOWED | { not: string }> = {
  operation: FOLLOWED,
  create: FOLLOWED,
  destroy: FOLLOWED,
  "part-operation": FOLLOWED,
  applier: FOLLOWED,
  observer: FOLLOWED,
  "read-observer": { not: SERVED_NAMES },
  stamp: FOLLOWED,
  "domain-service": FOLLOWED,
  "command-handler": FOLLOWED,
  "query-handler": FOLLOWED,
  "workflow-create": FOLLOWED,
  "workflow-reactor": FOLLOWED,
  "projection-fold": FOLLOWED,
  derived: FOLLOWED,
  function: FOLLOWED,
  criterion: FOLLOWED,
  "workflow-primary": { not: LISTED_AGAIN },
  "handler-answer": { not: LISTED_AGAIN },
  "create-answer": { not: LISTED_AGAIN },
  test: { not: NOT_AT_RUN_TIME },
  "e2e-test": { not: NOT_AT_RUN_TIME },
  seed: { not: NOT_AT_RUN_TIME },
  backfill: { not: MIGRATION },
  "projection-fill": { not: MIGRATION },
  "field-default": { not: NO_WRITE },
  "field-mask": { not: NO_WRITE },
  "param-default": { not: NO_WRITE },
  "rate-limit-key": { not: "it names a counter no caller reads back" },
  invariant: { not: NO_WRITE },
  "operation-gate": { not: NO_WRITE },
  "context-filter": { not: NO_WRITE },
  "write-scope": { not: NO_WRITE },
  "save-precondition": { not: NO_WRITE },
  "observer-guard": { not: WITH_ITS_BODY },
  "read-observer-guard": { not: NO_WRITE },
  "find-gate": { not: NO_WRITE },
  "find-filter": { not: NO_WRITE },
  "criterion-argument": { not: NO_WRITE },
  "retrieval-filter": { not: NO_WRITE },
  "projection-filter": { not: NO_WRITE },
  "projection-gate": { not: NO_WRITE },
  "projection-shape": { not: NO_WRITE },
  correlation: { not: NO_WRITE },
  "workflow-read-gate": { not: NO_WRITE },
  "policy-gate": { not: NO_WRITE },
  "policy-condition": { not: NO_WRITE },
  "policy-row": { not: NO_WRITE },
  "page-body": { not: BROWSER },
  "page-title": { not: BROWSER },
  "page-gate": { not: BROWSER },
  "menu-meta": { not: BROWSER },
  "state-init": { not: BROWSER },
  "component-body": { not: BROWSER },
  action: { not: BROWSER },
  frame: { not: BROWSER },
  notification: { not: BROWSER },
  "read-model-notice": { not: BROWSER },
};

const EXCEPT = Object.fromEntries(
  Object.entries(STORES).flatMap(([kind, a]) => (a === FOLLOWED ? [] : [[kind, a.not]])),
);

/** Whether every term of `pred` is among the masks `field` declares. */
function carries(field: FieldIR | undefined, pred: ExprIR): boolean {
  const mask = field && fieldMask(field);
  if (!mask) return false;
  const own = new Set(conjunctsOf(mask).map(exprKey));
  return conjunctsOf(pred).every((t) => own.has(exprKey(t)));
}

/** A part's operation goes by its part, as the bodies that call it name it (`Line.pay`). */
const unitOf = (b: Body): string =>
  b.source
    .split("/")
    .slice(b.kind === "part-operation" ? 2 : 1)
    .join(".");

/** The entity, projection or workflow a body's own members belong to. */
function ownerOf(b: Body): string | undefined {
  if (b.kind === "criterion") {
    return b.decl.targetType.kind === "entity" ? b.decl.targetType.name : undefined;
  }
  if (b.kind === "projection-fold") return b.source.split("/")[1];
  // A part's derived or function sits one level below its aggregate.
  const path = b.source.split("/");
  if (b.aggregate) {
    const part = b.aggregate.parts.find((p) => p.name === path[2]);
    return part?.name ?? b.aggregate.name;
  }
  return b.workflow?.name;
}

/** Follow every body of `ctx`: what each leaves for somebody else, and the
 *  `exposed(…)`s each reaches with what they waive. */
export function followedStores(ctx: BoundedContextIR, scope: MaskScope) {
  const stores: { store: Omit<MaskStore, "exit"> & { exit: Exit }; unit: string }[] = [];
  const waived = new Map<ExprIR, Label>();
  eachContextBody(ctx, EXCEPT, (b) => {
    const unit = unitOf(b);
    const owner = ownerOf(b);
    const sinks = {
      store: (store: MaskStore) => stores.push({ store, unit }),
      accept: (e: ExprIR, l: Label) => {
        if (l.size > 0 || !waived.has(e)) waived.set(e, l);
      },
    };
    // An observer writes only where its guard holds, so what it writes tells the guard.
    const guard = b.kind === "observer" ? b.decl.guard : undefined;
    if (b.form === "stmts" && guard)
      followStores(
        { stmts: [{ kind: "if", cond: guard, thenBody: [...b.stmts] }] },
        owner,
        scope,
        sinks,
      );
    else if (b.form === "stmts") {
      const op = b.kind === "operation" ? { op: b.decl } : {};
      followStores({ stmts: b.stmts, ...op }, owner, scope, sinks);
    } else if (b.form === "workflow") {
      const answers = "returnValue" in b.decl ? b.decl.returnValue : undefined;
      const body = { workflow: b.stmts, ...(answers ? { answers } : {}) };
      followStores(body, owner, scope, sinks);
    } else if (b.form === "expr") {
      const carried = followStores({ expr: b.expr }, owner, scope, sinks);
      if (owner === undefined || carried.size === 0) return;
      // A row logged is a concrete's, and that concrete's `inspect` is judged itself.
      if (b.aggregate?.isAbstract) return;
      if (b.kind === "derived" && b.decl === b.aggregate?.inspectDerived) {
        stores.push({ store: { exit: "log", owner: `${owner}.inspect`, carried }, unit });
      }
      if (b.kind !== "stamp") return;
      for (const a of b.decl.assignments) {
        if (a.value !== b.expr) continue;
        stores.push({ store: { exit: "field", owner, field: a.field, carried }, unit });
      }
    }
  });
  return { stores, waived };
}

/** Every masked value a body of `ctx` leaves where its mask does not follow,
 *  once per place written, target and field. */
export function maskedStores(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): MaskedStore[] {
  const scope = maskScope(ctx, contexts, { forOthers: true });
  const out = new Map<string, MaskedStore>();
  for (const { store, unit } of followedStores(ctx, scope).stores) {
    const field = store.field === undefined ? undefined : scope.fieldOf(store.owner, store.field);
    // A field nobody reads takes any value.
    if (field && scope.keepsSecret(store.owner, field.name)) continue;
    for (const [via, { unless: pred }] of store.carried) {
      if (TAKES[store.exit] === "field" && carries(field, pred)) continue;
      if (store.snapshot && recordsRows(store.owner, store.field)) continue;
      const target = store.field === undefined ? store.owner : `${store.owner}.${store.field}`;
      // What a new row is given is told of once, where it is made, and not where its
      // `create` puts it.
      const key = `${store.fresh ? unit : (store.at ?? unit)}>${target}<${via}`;
      if (out.has(key)) continue;
      const carriable = TAKES[store.exit] === "field";
      const secret = revealsToNobody(pred);
      // `unservedLineageInputs` refuses this one, and no `exposed(…)` helps.
      if (secret && store.exit === "field" && field?.provenanced && !isNeverRead(field)) continue;
      out.set(key, { exit: store.exit, unit: store.at ?? unit, target, via, carriable, secret });
    }
  }
  // That there is an event or a row tells no more than a field of it does.
  const told = new Set([...out.values()].map((l) => `${l.unit}>${l.target}<${l.via}`));
  const byField = (l: MaskedStore): boolean =>
    [...told].some((k) => k.startsWith(`${l.unit}>${l.target}.`) && k.endsWith(`<${l.via}`));
  return [...out.values()].filter((l) => l.target.includes(".") || !l.carriable || !byField(l));
}

// ── Lineage ──────────────────────────────────────────────────────────────────

/** One served `provenanced` field whose lineage would list a value its readers
 *  may not read. */
export interface UnservedInput {
  /** The body that writes it. */
  unit: string;
  /** `<Entity>.<field>` of the field written. */
  target: string;
  /** `<Entity>.<member>` of the field it reads. */
  via: string;
  /** `masked`: hidden from some callers.  `never`: an `internal` or `secret`
   *  field. */
  hidden: "masked" | "never";
}

/** What hides an input of a lineage, by the reason a refusal names. */
const HIDDEN: Record<UnservedInput["hidden"], (f: FieldIR) => ExprIR | undefined> = {
  never: (f) => (isNeverRead(f) ? NOBODY : undefined),
  masked: fieldMask,
};

/** Every served `provenanced` field a body of `ctx` writes from a value its
 *  readers may not read.  Its lineage lists what the assigned expression names
 *  (`lineageInputs`), a list with all its parts, and is served with the field.  `exposed(…)` accepts that the
 *  computed value is seen, never those: it does not change the answer here.
 *  A masked value the written one carries is `maskedStores`' to refuse. */
export function unservedLineageInputs(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): UnservedInput[] {
  const out = new Map<string, UnservedInput>();
  for (const [hidden, hides] of Object.entries(HIDDEN) as [
    UnservedInput["hidden"],
    (typeof HIDDEN)[UnservedInput["hidden"]],
  ][]) {
    const scope = maskScope(ctx, contexts, { forOthers: true, hides });
    for (const { store, unit } of followedStores(ctx, scope).stores) {
      const field = store.field === undefined ? undefined : scope.fieldOf(store.owner, store.field);
      if (store.exit !== "field" || !field?.provenanced || isNeverRead(field)) continue;
      const target = `${store.owner}.${field.name}`;
      const listed = hidden === "never" ? [store.carried, store.named] : [store.named];
      for (const [via, { unless: pred }] of listed.flatMap((l) => [...(l ?? [])])) {
        if (hidden === "masked" && (carries(field, pred) || store.carried.has(via))) continue;
        const leak = { target, unit: store.at ?? unit, via, hidden };
        out.set(JSON.stringify(leak), leak);
      }
    }
  }
  return [...out.values()];
}

// ── Migrations ───────────────────────────────────────────────────────────────

/** One value a migration copies from a row into a stored field. */
export interface MigrationCopy {
  source: string;
  /** Where the row it reads and the field it writes are declared. */
  from: { ctx: BoundedContextIR; owner: string };
  to: { ctx: BoundedContextIR; owner: string; field: string };
  value: ExprIR;
}

export const everyContext = (loom: LoomModel): BoundedContextIR[] => [
  ...loom.contexts,
  ...loom.systems.flatMap((s) => s.subdomains.flatMap((d) => d.contexts)),
];

export function migrationCopiesOf(
  loom: LoomModel,
  contexts: readonly BoundedContextIR[],
): MigrationCopy[] {
  const context = (name: string) => contexts.find((c) => c.name === name);
  const out: MigrationCopy[] = [];
  for (const b of loom.backfillIntents) {
    const ctx = context(b.context);
    const source = `migration/${b.migration}`;
    const row = ctx && { ctx, owner: b.aggregate };
    if (row) out.push({ source, from: row, to: { ...row, field: b.field }, value: b.value });
  }
  for (const { migration, projection, fill } of loom.projectionFillIntents) {
    const read = fill && context(fill.sourceContext);
    const ctx = contexts.find((c) => c.projections.some((p) => p.name === projection));
    if (!read || !ctx) continue;
    const source = `migration/${migration}`;
    const from = { ctx: read, owner: fill.source };
    for (const { field, value } of fill.selects) {
      out.push({ source, from, to: { ctx, owner: projection, field }, value });
      // Which rows are copied tells what the `where` compared.
      if (fill.filter) {
        out.push({ source, from, to: { ctx, owner: projection, field }, value: fill.filter });
      }
    }
  }
  return out;
}

/** What the `migration` blocks copy: a masked value stored in a field without
 *  its mask, and each `exposed(…)` that accepts one.  A migration runs in no
 *  request, but what it writes is read in every later one. */
export function migrationCopies(loom: LoomModel): { stores: MaskedStore[]; exposures: Exposure[] } {
  const stores = new Map<string, MaskedStore>();
  const accepted = new Map<ExprIR, Exposure>();
  const contexts = everyContext(loom);
  for (const { source, from, to, value } of migrationCopiesOf(loom, contexts)) {
    const scope = maskScope(from.ctx, contexts, { forOthers: true });
    const carried = followStores({ expr: value }, from.owner, scope, {
      store: () => {},
      accept: (e, waived) => {
        const at = e.origin ? { origin: e.origin } : {};
        accepted.set(e, {
          source,
          waives: [...waived.keys()],
          rows: [],
          asked: false,
          chosen: [],
          ...at,
        });
      },
    });
    const taker = maskScope(to.ctx, contexts);
    if (taker.keepsSecret(to.owner, to.field)) continue;
    const field = taker.fieldOf(to.owner, to.field);
    const target = `${to.owner}.${to.field}`;
    for (const [via, { unless: pred }] of carried) {
      if (carries(field, pred)) continue;
      const secret = revealsToNobody(pred);
      const leak = { exit: "field", unit: source, target, via, carriable: true, secret } as const;
      stores.set(`${source}>${target}<${via}`, leak);
    }
  }
  return { stores: [...stores.values()], exposures: [...accepted.values()] };
}

/** True when `e` is written `exposed(…)`. */
const isExposed = (e: ExprIR): e is ExprIR & { kind: "paren" } =>
  e.kind === "paren" && e.exposed === true;

// ── The event log ────────────────────────────────────────────────────────────

/** One hidden field a fold fills from an event field somebody is answered. */
export interface LoggedInClear {
  /** The event-sourced aggregate, or the folded projection, that holds it. */
  owner: string;
  projection?: true;
  /** The field written: `<field>`, or `<Part>.<field>`. */
  field: string;
  event: string;
  eventField: string;
  /** The field written is a `secret`. */
  secret: boolean;
}

/** The label of an event field that a reader is answered.  A `secret` one
 *  has none. */
const STREAM = "stream:";

const isStreamKey = (key: string): boolean => key.startsWith(STREAM);

const streamKey = (event: string, field: string): string =>
  `${STREAM}${partMemberKey(event, field)}`;

/** The event field a stream label names. */
function streamed({ owner, member }: HiddenMember): FieldRef {
  if (owner === undefined) throw new Error(`the event of the streamed field '${member}' is lost`);
  return { owner, field: member };
}

/** The events, by key, whose fields a route answers to a reader, each with what it
 *  answers.  An event-sourced aggregate's stream (the events it folds) and the
 *  dead letters (those a durable channel carries, where a `policy` line opens
 *  `read DeadLetter`) answer a masked field to whom its mask admits: `all`.
 *  The browser stream (a broadcast channel) leaves a masked field out: `clear`.
 *  History routes answer audit records, not events. */
function answeredEvents(
  contexts: readonly BoundedContextIR[],
): ReadonlyMap<string, "all" | "clear"> {
  const out = new Map<string, "all" | "clear">();
  for (const ctx of contexts) {
    const own = (event: string): string => eventKey(ctx.name, event);
    for (const e of [...realtimeEventTypes(ctx)].map(own)) if (!out.has(e)) out.set(e, "clear");
    for (const e of [
      ...ctx.aggregates
        .filter((a) => a.persistedAs === "eventLog")
        .flatMap((a) => a.appliers.map((x) => own(x.event))),
      ...deadLetterEvents(ctx, contexts),
    ])
      out.set(e, "all");
  }
  return out;
}

/** Something whose fields only folds of events write. */
interface Folded {
  name: string;
  projection?: true;
  folds: readonly (Pick<ApplyIR, "param" | "statements"> & HeardEvent)[];
}

/** The event-sourced aggregates and folded projections of `ctx`.  A fold of an
 *  event nobody is answered brings no label. */
function foldedHolders(ctx: BoundedContextIR, contexts: readonly BoundedContextIR[]): Folded[] {
  const answered = answeredEvents(contexts);
  return [
    ...ctx.aggregates
      .filter((a) => a.persistedAs === "eventLog")
      .map((a) => ({ name: a.name, folds: a.appliers })),
    ...ctx.projections.map((p) => ({
      name: p.name,
      projection: true as const,
      folds: p.handlers.map(loweredProjectionOn).filter((h) => answered.has(heardKey(h, ctx.name))),
    })),
  ].filter((h) => h.folds.length > 0);
}

/** What the folds of `holder` write into hidden fields from what a reader is
 *  answered, and each `exposed(…)` that drops such a value.  A field holds
 *  what any fold writes into it, so the folds are followed until no field gains
 *  a label.  `unwaived` reads through `exposed(…)`. */
function foldsInto(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  holder: Folded,
  unwaived?: true,
) {
  const answered = answeredEvents(contexts);
  const state = new Map<string, Label>();
  const leaks = new Map<string, LoggedInClear>();
  const dropped = new Map<ExprIR, Label>();
  let grew = true;
  while (grew) {
    grew = false;
    const scope = maskScope(ctx, contexts, unwaived ? { unwaived } : {});
    const declared = scope.memberLabel;
    scope.memberLabel = (owner, member) =>
      new Map([
        ...declared(owner, member),
        ...(state.get(`${owner ?? holder.name}.${member}`) ?? []),
      ]);
    const written = (owner: string, field: string, carried: Label): void => {
      const from = [...carried].filter(([key]) => isStreamKey(key));
      if (from.length === 0) return;
      const at = `${owner}.${field}`;
      const held = state.get(at) ?? new Map<string, HiddenMember>();
      if (from.some(([key]) => !held.has(key))) {
        state.set(at, new Map([...held, ...from]));
        grew = true;
      }
      const target = scope.fieldOf(owner, field);
      const secret = target?.access === "secret";
      if (!target || !(secret || fieldMask(target))) return;
      const hides = fieldMask(target);
      for (const [, source] of from) {
        const { owner: event, field: eventField } = streamed(source);
        const sources = eventsNamed(ctx, event).map((e) =>
          e.fields.find((f) => f.name === eventField),
        );
        // A route answers whoever the event field's mask admits, so it must
        // carry every mask of the field it fills.  Nobody may read a `secret`.
        if (!secret && hides && sources.every((f) => carries(f, hides))) continue;
        const leak: LoggedInClear = {
          owner: holder.name,
          ...(holder.projection ? { projection: true as const } : {}),
          field: owner === holder.name ? field : at,
          event,
          eventField,
          secret,
        };
        leaks.set(JSON.stringify(leak), leak);
      }
    };
    for (const fold of holder.folds) {
      // Every field has an entry: one that is missing would read as the whole
      // event.
      const arrives = new Map<string, Label>(
        eventsNamed(ctx, fold.event)
          .flatMap((e) => e.fields)
          .map((f) => {
            const read =
              f.access !== "secret" &&
              (answered.get(heardKey(fold, ctx.name)) === "all" || !fieldMask(f));
            const [, source] = hiddenMember(fold.event, f.name, NOBODY);
            const label = read ? [[streamKey(fold.event, f.name), source] as const] : [];
            return [f.name, new Map(label)] as const;
          }),
      );
      followFold(fold, holder.name, arrives, scope, {
        store: (s) => {
          if (s.field !== undefined) written(s.owner, s.field, s.carried);
        },
        accept: (e, waived) => dropped.set(e, waived),
      });
    }
  }
  return { leaks: [...leaks.values()], dropped };
}

/** The folds of `ctx` that fill a masked or `secret` field from an event field
 *  that does not carry its masks, however the value gets there.  A route that
 *  answers the event answers the value whatever the field says: an
 *  event-sourced row is stored as its events, and a projection's column is a
 *  copy of one.  The `exposed(…)`s that accept one are returned beside them. */
export function maskedStateLoggedInClear(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): {
  leaks: LoggedInClear[];
  accepted: ReadonlySet<ExprIR>;
} {
  const leaks: LoggedInClear[] = [];
  const accepted = new Set<ExprIR>();
  for (const holder of foldedHolders(ctx, contexts)) {
    const found = foldsInto(ctx, contexts, holder);
    leaks.push(...found.leaks);
    if (found.dropped.size === 0) continue;
    const through = new Set(
      foldsInto(ctx, contexts, holder, true).leaks.map((l) => streamKey(l.event, l.eventField)),
    );
    for (const [e, waived] of found.dropped) {
      const keys = [...waived.keys()].filter(isStreamKey);
      if (keys.some((k) => through.has(k))) accepted.add(e);
    }
  }
  return { leaks, accepted };
}

// ── The broker ───────────────────────────────────────────────────────────────

/** One masked or `secret` event field a broker carries. */
export interface BrokerMask {
  context: string;
  channel: string;
  storage: string;
  event: string;
  field: FieldIR;
  /** The values every `emit` of the event writes into it. */
  writes: ExprIR[];
}

/** Whether every `emit` accepts that the field's value is published in clear.
 *  An event no `emit` raises comes from hand-written code, where nothing can
 *  be marked, so it is not accepted. */
export const brokerAccepted = (m: BrokerMask): boolean =>
  m.writes.length > 0 && m.writes.every(isExposed);

/** Every masked or `secret` field of an event a deployable's broker carries.  An
 *  `internal` one may cross: the deployable that reads it serves it no more
 *  than this one does.  The message
 *  is published in clear, and the deployable that reads it applies its own
 *  rules; delivery inside one deployable is not affected. */
export function brokerMasks(sys: SystemIR): BrokerMask[] {
  const contexts = new Map(sys.subdomains.flatMap((sd) => sd.contexts).map((c) => [c.name, c]));
  const out = new Map<string, BrokerMask>();
  for (const d of sys.deployables) {
    for (const b of brokerChannelBindings(d, sys)) {
      const ctx = contexts.get(b.contextName);
      for (const event of ctx?.events.filter((e) => b.events.includes(e.name)) ?? []) {
        for (const field of event.fields.filter((f) => fieldMask(f) || f.access === "secret")) {
          const key = `${b.contextName}/${b.channelName}/${event.name}/${field.name}`;
          if (out.has(key)) continue;
          out.set(key, {
            context: b.contextName,
            channel: b.channelName,
            storage: b.storageName,
            event: event.name,
            field,
            writes: emittedInto(ctx!, event.name, field.name),
          });
        }
      }
    }
  }
  return [...out.values()];
}

/** Every value an `emit` in `ctx` writes into `event`'s `field`. */
function emittedInto(ctx: BoundedContextIR, event: string, field: string): ExprIR[] {
  const out: ExprIR[] = [];
  const take = (s: StmtIR | WorkflowStmtIR): void => {
    if (s.kind !== "emit" || s.eventName !== event) return;
    for (const f of s.fields) if (f.name === field) out.push(f.value);
  };
  eachContextBody(ctx, EXCEPT, (b) => {
    if (b.form === "stmts") for (const s of b.stmts) walkStmtsDeep(s, take);
    if (b.form === "workflow") for (const s of b.stmts) walkWorkflowStmtsDeep(s, take);
  });
  return out;
}

// ── `exposed(…)` ─────────────────────────────────────────────────────────────

/** Every context of `sys`, to resolve what a projection of `ctx` reads. */
export const contextsOf = (
  sys: SystemIR | undefined,
  ctx: BoundedContextIR,
): readonly BoundedContextIR[] => sys?.subdomains.flatMap((sd) => sd.contexts) ?? [ctx];

/** Every `exposed(…)` in `ctx`'s bodies, with what it accepts. */
export function exposures(ctx: BoundedContextIR, sys: SystemIR | undefined): Exposure[] {
  const { waived } = followedStores(ctx, maskScope(ctx, contextsOf(sys, ctx), { forOthers: true }));
  const waives = new Map<ExprIR, readonly string[]>(
    [...waived].map(([e, label]) => [e, [...label.keys()]] as const),
  );
  for (const p of ctx.projections) {
    for (const [e, members] of projectionMaskReads(p, ctx, contextsOf(sys, ctx)).waived) {
      waives.set(e, members);
    }
  }
  for (const [e, members] of secretFilters(ctx, contextsOf(sys, ctx)).waived) {
    waives.set(e, [...new Set([...(waives.get(e) ?? []), ...members])]);
  }
  for (const [e, members] of [
    ...exposedLookups(ctx, contextsOf(sys, ctx)),
    ...maskedRowPredicates(ctx, contextsOf(sys, ctx), sys).waived,
    ...maskedRefusals(ctx, contextsOf(sys, ctx), claimsOf(sys)).waived,
  ]) {
    waives.set(e, [...new Set([...(waives.get(e) ?? []), ...members])]);
  }
  for (const [e, members] of [
    ...sensitiveValues(ctx, contextsOf(sys, ctx)).waived,
    ...untaggedCopies(contextsOf(sys, ctx)).waived,
  ]) {
    waives.set(e, [...new Set([...(waives.get(e) ?? []), ...members])]);
  }
  const gates = readGatesOf(contextsOf(sys, ctx), ctx);
  const asked = new Set<ExprIR>(maskedStateLoggedInClear(ctx, contextsOf(sys, ctx)).accepted);
  for (const m of sys ? brokerMasks(sys) : []) for (const w of m.writes) asked.add(w);
  const chosen = acceptedChoices(ctx, contextsOf(sys, ctx), claimsOf(sys));
  const out = new Map<ExprIR, Exposure>();
  forEachContextExpr(ctx, ({ expr, source }) => {
    if (!isExposed(expr) || out.has(expr)) return;
    const at = expr.origin ? { origin: expr.origin } : {};
    const rows = existsReadGates(expr.inner, gates).map((g) => g.aggregate);
    out.set(expr, {
      source,
      waives: waives.get(expr) ?? [],
      rows,
      asked: asked.has(expr),
      chosen: chosen.get(expr) ?? [],
      ...at,
    });
  });
  return [...out.values()];
}
