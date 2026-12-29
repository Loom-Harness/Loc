import { ref } from "../../../generator/_imports/symbol.js";
import { jsGlobal, tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { tsTodayCalendarDate } from "../../../generator/typescript/codec-spelling.js";
import { eventRowClassOf } from "../../../generator/typescript/emit/mikroorm.js";
import { storedValueObject } from "../../../generator/typescript/emit/value-objects.js";
import { barrel } from "../../../generator/typescript/layout.js";
import {
  domainTypeRef,
  renderModuleExpr,
  renderModuleType,
} from "../../../generator/typescript/render-module-expr.js";
import {
  eventToDataFn,
  rowToEventFn,
  streamTypeOf,
} from "../../../generator/typescript/repository-eventsourced-builder.js";
import { T, T as TS, TT } from "../../../generator/typescript/ts-symbols.js";
import {
  eventSourcedWorkflows,
  foldedEventNames,
  stateZero,
  workflowStreamType,
} from "../../../ir/plan/index.js";
import { workflowInstanceRowScope } from "../../../ir/plan/route-scope.js";
import type {
  EnrichedBoundedContextIR,
  EventIR,
  StmtIR,
  TypeIR,
  WorkflowIR,
} from "../../../ir/types/loom-ir.js";
import { mergedFrom } from "../../../ir/util/merge-contexts.js";
import { findValueObjectInScope } from "../../../ir/util/reachable-types.js";
import { declaredEvent, eventIdent } from "../../../ir/util/view-names.js";

// ---------------------------------------------------------------------------
// Event-sourced workflows on Hono (workflow-and-applier.md A2-S5b) — the saga
// analogue of a `persistedAs: eventLog` aggregate.  Instead of a mutable
// `<wf>` correlation-state row, an `eventSourced` workflow persists as an
// append-only `<wf>_events` stream (keyed by the correlation field) and folds
// it through the `apply(...)` blocks at load time, exactly like the aggregate
// event store (repository-eventsourced-builder.ts).
//
// This module emits the per-workflow fold machinery (the file-local helpers a
// dispatch handler calls); the handler itself lives in workflow-builder.ts
// (`emitEventSourcedHandlerFn`), where the shared workflow statement spine +
// repo wiring already live.  Reuses the aggregate event store's `eventToData`
// / `rowToEvent` (de)serialisers — the stream row shape is identical.
// ---------------------------------------------------------------------------

/** The Drizzle stream-table const for a workflow — the single per-context
 *  `<ctx>_events` log (event-log-architecture.md), shared by every ES aggregate
 *  and ES workflow in the context and discriminated by `stream_type`.  Named
 *  after the OWNING context so a merged multi-context deployable references the
 *  same const the schema emits (`<owner>Events`). */
function streamTable(ownerName: string): string {
  return `${TS.schema}.${DOMAIN_NAMES.ts.stem(ownerName)}Events`;
}

/** `<T>State` type name. */
export function stateTypeName(wf: WorkflowIR): string {
  return `${DOMAIN_NAMES.ts.type(wf.name)}State`;
}

/** A typed initial value for a required saga-state field at fold-from-zero —
 *  overwritten by the first applier that sets it, but needed so the state
 *  literal satisfies its type.  Mirrors the state-based saga's
 *  `defaultLiteralFor`, but typed (enum → first value, money → `new
 *  Decimal(0)`, datetime → `new Date()`). */
function initialValueFor(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  const z = stateZero(t, ctx);
  switch (z.kind) {
    case "int":
    case "decimal":
      return "0";
    case "long":
      return "0n";
    case "money":
      return `new ${T.Decimal}(0)`;
    case "bool":
      return "false";
    case "datetime":
      return "new Date()";
    case "date":
      return tsTodayCalendarDate();
    case "json":
      return "{}";
    case "enum":
      return z.first ? `"${z.first}"` : `""`;
    case "array":
      return "[]";
    case "id":
      return `"" as ${renderModuleType(z.type)}`;
    case "valueobject": {
      // Built as a stored one is: a zero need not satisfy its invariants.
      const vo = findValueObjectInScope(ctx, z.name);
      const args = (vo?.fields ?? []).map((f) =>
        f.optional || f.type.kind === "optional" ? "null" : initialValueFor(f.type, ctx),
      );
      return storedValueObject(vo, domainTypeRef(z.name), args.join(", "));
    }
    default:
      return `""`;
  }
}

/** Render one applier statement against the folded `state` object — the
 *  `this.<field>` seam resolves to `state.<field>` (a plain mutable record, not
 *  the aggregate's private-field class).  An applier is a pure fold: state
 *  writes, local bindings, a bare expression and a branch.  Every other kind
 *  (`emit` / a call statement / a guard / `return`) is refused at validation
 *  for every backend (structural-checks.ts, the applier rules, and
 *  `src/ir/validate/checks/body-stmt-vocabulary.ts`), so reaching that arm is
 *  an internal invariant violation. */
function renderApplierStmt(s: StmtIR, indent: string): string {
  const target = (segments: readonly string[]): string => `state.${segments.join(".")}`;
  const ES = { thisName: "state" } as const;
  const nested = (stmts: readonly StmtIR[]): string =>
    stmts.map((b) => `${renderApplierStmt(b, `${indent}  `)}\n`).join("");
  switch (s.kind) {
    case "assign":
      return `${indent}${target(s.target.segments)} = ${renderModuleExpr(s.value, ES)};`;
    case "add":
      return `${indent}${target(s.target.segments)}.push(${renderModuleExpr(s.value, ES)});`;
    case "remove": {
      const path = target(s.target.segments);
      const value = renderModuleExpr(s.value, ES);
      return `${indent}{ const __i = ${path}.findIndex((e) => e === (${value})); if (__i >= 0) ${path}.splice(__i, 1); }`;
    }
    case "let":
      // Escaped like every `refKind: "let"` use site (`let new` → `new_`).
      return `${indent}const ${DOMAIN_NAMES.ts.binding(s.name)} = ${renderModuleExpr(s.expr, ES)};`;
    case "expression":
      return `${indent}${renderModuleExpr(s.expr, ES)};`;
    case "if": {
      const head = `${indent}if (${renderModuleExpr(s.cond, ES)}) {\n${nested(s.thenBody)}${indent}}`;
      if (!s.elseBody) return head;
      return `${head} else {\n${nested(s.elseBody)}${indent}}`;
    }
    // Enumerated rather than left to a bare `default` so a new statement kind
    // is a COMPILE error here (the `never` below) and has to be classified —
    // fold-able or refused — instead of silently inheriting the refusal.
    case "precondition":
    case "requires":
    case "return":
    case "emit":
    case "call":
    case "append":
    case "for-each":
    case "variant-match":
      throw new Error(
        `es-workflow applier: unexpected statement kind '${s.kind}' (appliers are pure folds)`,
      );
    default: {
      const _exhaustive: never = s;
      return _exhaustive;
    }
  }
}

/** The file-local fold helpers for one event-sourced workflow:
 *    type <T>State                       — the folded saga state shape
 *    fold<T>(key, events): <T>State       — fold-from-zero through the appliers
 *    apply<T>(state, ev): void            — per-event applier dispatch
 *    load<T>Events(db, key): Events[]      — read + deserialise the stream
 *    append<T>Events(db, key, events)      — gap-free append of the own-events
 *    <T>_FOLDED_EVENTS                     — the event types this workflow folds
 *  Reads the `<wf>_events` Drizzle table the schema emitter produces. */
export function emitWorkflowFoldHelpers(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  opts: {
    resolveStreamContext?: (name: string) => string | undefined;
    /** `persistence: mikroorm` — read/append the `<ctx>_events` stream through
     *  the EntityManager instead of Drizzle.  Without this branch the helpers
     *  emitted `drizzle-orm` calls unconditionally, so a mikroorm project (which
     *  does not install drizzle) died at import: `Cannot find package
     *  'drizzle-orm' imported from http/workflows.ts`. */
    usingMikro?: boolean;
  } = {},
): string[] {
  const T = DOMAIN_NAMES.ts.type(wf.name);
  const corr = wf.correlationField as string;
  // Resolve the workflow's OWNING context — `ctx` may be a merged union of
  // several contexts (multi-context deployable), so the shared `<ctx>_events`
  // log const must be named after the owner (matching the schema + migrations).
  const owner = opts.resolveStreamContext?.(wf.name) ?? ctx.name;
  const rowToEvent = rowReaderOf(wf, ctx);
  const table = streamTable(owner);
  // The stream-type discriminator that carves this workflow's slice out of the
  // shared per-context event log — mirrors the ES aggregate repo's
  // `stream_type = "<Agg>"`.
  const streamType = workflowStreamType(wf);
  // MikroORM branch: the same stream, reached through the EntityManager over the
  // generated `<Ctx>EventRow` entity (db/entities.ts) rather than the drizzle
  // table const.  `dbT` types every helper's `db` param accordingly.
  const mikro = opts.usingMikro === true;
  const eventRow = ref(tsNamed(barrel("entities"), eventRowClassOf(owner)));
  const dbT = mikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TS.schema}>`;
  // The instance rows' scope: the column each stored event carries the
  // starting tenant in, and each instance read filters on.
  const rowScope = workflowInstanceRowScope(wf);
  // The log is keyed by (stream type, stream id, version), so two tenants' streams
  // of one correlation key differ in the stream id.  A stream written before
  // the column existed keeps the bare key and no tenant.
  const separator = JSON.stringify("\u001f");
  const streamId = rowScope ? `tenant + ${separator} + key` : "key";
  const out: string[] = [];

  // State type — every saga state field (the correlation key + folded state).
  out.push(`type ${T}State = {`);
  for (const f of wf.stateFields ?? []) {
    const opt = f.optional || f.type.kind === "optional";
    out.push(
      `  ${f.name}${opt ? "?" : ""}: ${renderModuleType(f.type.kind === "optional" ? f.type.inner : f.type)};`,
    );
  }
  out.push(`};`);

  // apply<T> — fold one event into the state (one arm per applier).
  out.push(`function apply${T}(state: ${T}State, ev: ${TT.Events}.DomainEvent): void {`);
  out.push(`  switch (ev.type) {`);
  for (const ap of wf.appliers ?? []) {
    out.push(`    case ${JSON.stringify(ap.event)}: {`);
    out.push(
      `      const ${DOMAIN_NAMES.ts.binding(ap.param)} = ev as ${TT.Events}.${eventIdent(ap.event)};`,
    );
    out.push(`      void ${DOMAIN_NAMES.ts.binding(ap.param)};`);
    for (const s of ap.statements) out.push(renderApplierStmt(s, "      "));
    out.push(`      break;`);
    out.push(`    }`);
  }
  out.push(`  }`);
  out.push(`}`);

  // fold<T> — fold-from-zero: seed the correlation key + typed defaults, then
  // replay the stream.
  const seeds = (wf.stateFields ?? [])
    .filter((f) => !(f.optional || f.type.kind === "optional"))
    .map((f) =>
      f.name === corr
        ? `${f.name}: key as ${renderModuleType(f.type)}`
        : `${f.name}: ${initialValueFor(f.type, ctx)}`,
    );
  out.push(`function fold${T}(key: string, events: ${TT.Events}.DomainEvent[]): ${T}State {`);
  out.push(`  const state: ${T}State = { ${seeds.join(", ")} };`);
  out.push(`  for (const ev of events) apply${T}(state, ev);`);
  out.push(`  return state;`);
  out.push(`}`);

  // load<T>Events — read + deserialise the per-correlation stream in order.
  out.push(`async function load${T}Events(`);
  out.push(`  db: ${dbT},`);
  out.push(`  key: string,`);
  // A scoped stream is one (tenant, key) pair's.
  if (rowScope) out.push(`  tenant: string,`);
  out.push(`): Promise<${TT.Events}.DomainEvent[]> {`);
  if (mikro) {
    out.push(`  const rows = await db.find(`);
    out.push(`    ${eventRow},`);
    out.push(
      `    { streamType: "${streamType}", streamId: ${streamId}${rowScope ? `, ${rowScope.field}: tenant` : ""} },`,
    );
    out.push(`    { orderBy: { version: "asc" } },`);
    out.push(`  );`);
  } else {
    out.push(`  const rows = await db`);
    out.push(`    .select()`);
    out.push(`    .from(${table})`);
    const scoped = rowScope ? `, ${TS.eq}(${table}.${rowScope.field}, tenant)` : "";
    out.push(
      `    .where(${TS.and}(${TS.eq}(${table}.streamType, "${streamType}"), ${TS.eq}(${table}.streamId, ${streamId})${scoped}))`,
    );
    out.push(`    .orderBy(${table}.version);`);
  }
  out.push(`  return rows.map((r) => ${rowToEvent}({ type: r.type, data: r.data }));`);
  out.push(`}`);

  // A stream written before the column existed keeps its bare key and no tenant.
  // No load reads it; a reaction that finds nothing asks whether one is there.
  const reacts =
    (wf.subscriptions?.length ?? 0) > 0 ||
    (wf.creates ?? []).some((c) => c.triggerKind === "event");
  if (rowScope && reacts) {
    out.push(`async function hasUnscoped${T}Stream(db: ${dbT}, key: string): Promise<boolean> {`);
    if (mikro) {
      out.push(
        `  return (await db.count(${eventRow}, { streamType: "${streamType}", streamId: key, ${rowScope.field}: null })) > 0;`,
      );
    } else {
      out.push(`  const rows = await db`);
      out.push(`    .select({ version: ${table}.version })`);
      out.push(`    .from(${table})`);
      out.push(
        `    .where(${TS.and}(${TS.eq}(${table}.streamType, "${streamType}"), ${TS.eq}(${table}.streamId, key), ${TS.isNull}(${table}.${rowScope.field})))`,
      );
      out.push(`    .limit(1);`);
      out.push(`  return rows.length > 0;`);
    }
    out.push(`}`);
  }

  // loadAll<T> — read every stream, group by correlation key, fold each.  The
  // instance-LIST read body (workflow-instance-visibility.md) mirrors the
  // event-sourced AGGREGATE's `_loadAll` group-fold.
  out.push(`async function loadAll${T}(`);
  out.push(`  db: ${dbT},`);
  if (rowScope) out.push(`  tenants: string[],`);
  out.push(`): Promise<${T}State[]> {`);
  if (mikro) {
    out.push(`  const rows = await db.find(`);
    out.push(`    ${eventRow},`);
    out.push(
      `    { streamType: "${streamType}"${rowScope ? `, ${rowScope.field}: { $in: tenants }` : ""} },`,
    );
    out.push(`    { orderBy: { streamId: "asc", version: "asc" } },`);
    out.push(`  );`);
  } else {
    out.push(`  const rows = await db`);
    out.push(`    .select()`);
    out.push(`    .from(${table})`);
    out.push(
      rowScope
        ? `    .where(${TS.and}(${TS.eq}(${table}.streamType, "${streamType}"), ${TS.inArray}(${table}.${rowScope.field}, tenants)))`
        : `    .where(${TS.eq}(${table}.streamType, "${streamType}"))`,
    );
    out.push(`    .orderBy(${table}.streamId, ${table}.version);`);
  }
  out.push(`  const byStream = new Map<string, ${TT.Events}.DomainEvent[]>();`);
  out.push(`  for (const r of rows) {`);
  out.push(`    const list = byStream.get(r.streamId) ?? [];`);
  out.push(`    list.push(${rowToEvent}({ type: r.type, data: r.data }));`);
  out.push(`    byStream.set(r.streamId, list);`);
  out.push(`  }`);
  const streamKey = rowScope ? `id.slice(id.indexOf(${separator}) + 1)` : "id";
  out.push(`  return [...byStream.entries()].map(([id, evs]) => fold${T}(${streamKey}, evs));`);
  out.push(`}`);

  // append<T>Events — gap-free append of the workflow's own (folded) events.
  out.push(`async function append${T}Events(`);
  out.push(`  db: ${dbT},`);
  out.push(`  key: string,`);
  out.push(`  events: ${TT.Events}.DomainEvent[],`);
  if (rowScope) out.push(`  tenant: string,`);
  out.push(`): Promise<void> {`);
  out.push(`  if (events.length === 0) return;`);
  if (mikro) {
    out.push(
      `  const prior = await db.find(${eventRow}, { streamType: "${streamType}", streamId: ${streamId} });`,
    );
  } else {
    out.push(`  const prior = await db`);
    out.push(`    .select({ version: ${table}.version })`);
    out.push(`    .from(${table})`);
    out.push(
      `    .where(${TS.and}(${TS.eq}(${table}.streamType, "${streamType}"), ${TS.eq}(${table}.streamId, ${streamId})));`,
    );
  }
  out.push(`  let version = prior.reduce((m, r) => Math.max(m, r.version), 0);`);
  out.push(`  const rows = events.map((event) => ({`);
  out.push(`    streamType: "${streamType}",`);
  out.push(`    streamId: ${streamId},`);
  out.push(`    version: ++version,`);
  out.push(`    type: ${streamTypeOf(wf.appliers.map((a) => ({ name: a.event })))},`);
  out.push(`    data: eventToData(event),`);
  if (rowScope) out.push(`    ${rowScope.field}: tenant,`);
  out.push(`  }));`);
  if (mikro) {
    // `occurredAt` is NOT NULL on the entity and has no DB default (the drizzle
    // table defaults it), so the EntityManager path supplies it explicitly.
    out.push(
      `  for (const row of rows) db.persist(db.create(${eventRow}, { ...row, occurredAt: new Date() }));`,
    );
    out.push(`  await db.flush();`);
  } else {
    out.push(`  await db.insert(${table}).values(rows);`);
  }
  out.push(`}`);

  // The event types this workflow folds (own-events appended to its stream;
  // other emitted events are choreography, re-published only).
  const folded = foldedEventNames(wf)
    .map((n) => JSON.stringify(n))
    .join(", ");
  out.push(`const ${T}_FOLDED_EVENTS: ReadonlySet<string> = new ${jsGlobal("Set")}([${folded}]);`);

  return out;
}

/** The functions that read a stored row back as its event.  A row holds the event's
 *  declared name, so one function reads every workflow's stream only while the
 *  folded events have a name each; where two contexts fold namesakes, each has its
 *  own function over its own events. */
function rowReaders(ctx: EnrichedBoundedContextIR): { name: string; events: EventIR[] }[] {
  const folded = new Set(eventSourcedWorkflows(ctx.workflows).flatMap(foldedEventNames));
  const of = (c: EnrichedBoundedContextIR) => c.events.filter((e) => folded.has(e.name));
  const all = of(ctx);
  if (new Set(all.map((e) => declaredEvent(e.name))).size === all.length)
    return [{ name: "rowToEvent", events: all }];
  return mergedFrom(ctx).flatMap((c) => {
    const events = of(c);
    return events.length === 0
      ? []
      : [{ name: `rowTo${DOMAIN_NAMES.ts.type(c.name)}Event`, events }];
  });
}

/** The one of them that reads `wf`'s stream. */
function rowReaderOf(wf: WorkflowIR, ctx: EnrichedBoundedContextIR): string {
  const folded = foldedEventNames(wf);
  const reader = rowReaders(ctx).find((r) =>
    folded.every((n) => r.events.some((e) => e.name === n)),
  );
  if (!reader) throw new Error(`no function reads the stream of workflow '${wf.name}'`);
  return reader.name;
}

/** The shared stream (de)serialisers for every event an ES workflow in this
 *  context folds — `eventToData` (domain → JSON row) and the functions that turn a
 *  row back into its tagged domain event.  Reuses the aggregate event store's
 *  emitters over the union of folded event types. */
export function emitWorkflowStreamSerializers(ctx: EnrichedBoundedContextIR): string[] {
  const readers = rowReaders(ctx);
  const events = readers.flatMap((r) => r.events);
  if (events.length === 0) return [];
  return [
    eventToDataFn(events, ctx),
    ...readers.flatMap((r) => ["", rowToEventFn(r.events, ctx, r.name)]),
  ];
}

/** Helper names the ES handler emitter (workflow-builder.ts) references. */
export function esHelperNames(wf: WorkflowIR): {
  fold: string;
  load: string;
  loadAll: string;
  append: string;
  foldedSet: string;
  hasUnscoped: string;
} {
  const T = DOMAIN_NAMES.ts.type(wf.name);
  return {
    fold: `fold${T}`,
    load: `load${T}Events`,
    loadAll: `loadAll${T}`,
    append: `append${T}Events`,
    hasUnscoped: `hasUnscoped${T}Stream`,
    foldedSet: `${T}_FOLDED_EVENTS`,
  };
}
