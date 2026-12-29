import { foldedEventNames, stateZero, workflowStreamType } from "../../ir/plan/index.js";
import type {
  EnrichedBoundedContextIR,
  EventIR,
  StmtIR,
  TypeIR,
  WorkflowIR,
} from "../../ir/types/loom-ir.js";
import { lines } from "../../util/code-builder.js";
import { plural } from "../../util/naming.js";
import { pyRef } from "../_imports/python.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { PY_CALENDAR_DATE } from "./emit/calendar-date.js";
import { vRow } from "./layout.js";
import { contextEventRowClassName } from "./py-columns.js";
import { PY, pyIdType, pyVoOrEnum } from "./py-symbols.js";
import { renderPyExpr } from "./render-expr.js";
import { fromData, toData } from "./repository-eventsourced-builder.js";
import { pyStateZero } from "./state-zero.js";

// ---------------------------------------------------------------------------
// Event-sourced workflows on Python/FastAPI (workflow-and-applier.md A2-S5b) —
// the saga analogue of a `persistedAs: eventLog` aggregate.  Instead of a
// mutable `<Wf>Row` correlation row, an `eventSourced` workflow persists as an
// append-only `<wf>_events` stream (keyed by the correlation field) and folds
// it through its `apply(...)` blocks on load, exactly like the aggregate event
// store (repository-eventsourced-builder.ts).
//
// Python aggregates fold against private `self._field` backing + properties,
// which doesn't fit a plain saga-state bag; so (like the Hono port) the fold
// target is a small class with PUBLIC attributes and the appliers render via a
// dedicated stmt renderer with `thisName: "__state"` (target → `__state.field`,
// value → `renderPyExpr(.., { thisName: "state" })`).  These helpers live in
// `app/host/dispatch.py` (where the handlers are); the dispatch handler's ES branch
// (dispatch-builder.ts) folds-on-load and appends own-events.
// ---------------------------------------------------------------------------

const SELECT = pyRef("sqlalchemy", "select");
const FUNC = pyRef("sqlalchemy", "func");
const INSERT = pyRef("sqlalchemy.dialects.postgresql", "insert");

/** Event-sourced workflows in a context. */

/** The shared per-context event-log row class (`<Ctx>EventRow`) an ES workflow
 *  appends its stream to — every ES aggregate + workflow in the context shares
 *  this one table, discriminated by `stream_type` (event-log-architecture.md).
 *  Named after the workflow's OWNING context: `ctx` may be a merged union of
 *  several contexts (multi-context deployable), so a bare `ctx.name` would
 *  reference the merge name instead of the row class the schema + repository
 *  emit.  `resolveStreamContext` maps the workflow back to its owner; absent →
 *  `ctx.name`, byte-identical for single-context systems. */
function esEventRow(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  resolveStreamContext?: (name: string) => string | undefined,
): string {
  return contextEventRowClassName(resolveStreamContext?.(wf.name) ?? ctx.name);
}

/** The fold-target class name (`TallyState`). */
export function esStateClass(wf: WorkflowIR): string {
  return `${DOMAIN_NAMES.python.type(wf.name)}State`;
}

/** Helper fn names the dispatch handler references.  `loadAll` is consumed by
 *  the instance-LIST read route (workflow-instance-visibility.md). */
export function esFns(wf: WorkflowIR): {
  fold: string;
  load: string;
  loadAll: string;
  append: string;
} {
  const s = DOMAIN_NAMES.python.stem(wf.name);
  return {
    fold: `fold_${s}`,
    load: `load_${s}_events`,
    loadAll: `load_all_${DOMAIN_NAMES.python.stem(plural(wf.name))}`,
    append: `_append_${s}_events`,
  };
}

/** The correlation field's id class (`OrderId`) — the stream key type. */
function corrIdClass(wf: WorkflowIR): string {
  const corr = wf.correlationField as string;
  const f = (wf.stateFields ?? []).find((x) => x.name === corr);
  const t = f && f.type.kind === "optional" ? f.type.inner : f?.type;
  if (t?.kind !== "id") {
    throw new Error(`python es-workflow: correlation field of '${wf.name}' must be id-typed`);
  }
  return pyIdType(t.targetName);
}

/** Python type annotation for a saga-state field (mypy --strict needs it). */
function pyStateType(t: TypeIR): string {
  if (t.kind === "optional") return `${pyStateType(t.inner)} | None`;
  if (t.kind === "id") return pyIdType(t.targetName);
  if (t.kind === "enum") return pyVoOrEnum(t.name);
  if (t.kind === "array") return `list[${pyStateType(t.element)}]`;
  if (t.kind === "primitive") {
    switch (t.name) {
      case "int":
      case "long":
        return "int";
      case "decimal":
        return "float";
      case "money":
        return PY.Decimal;
      case "bool":
        return "bool";
      case "datetime":
        return PY.datetime;
      case "date":
        return PY_CALENDAR_DATE;
      default:
        return "str";
    }
  }
  return "str";
}

/** Render one applier statement against the public `state` object — the
 *  `this.<field>` seam resolves to `state.<field>`.  An applier is a pure fold:
 *  state writes, local bindings, a bare expression and a branch.  Everything
 *  else (`emit` / a call statement / a guard / `return`) is refused at
 *  validation for every backend (structural-checks.ts, the applier rules, and
 *  `src/ir/validate/checks/body-stmt-vocabulary.ts`), so reaching that arm is
 *  an internal invariant violation. */
export function renderApplierStmt(s: StmtIR, indent: string): string {
  const target = (segments: readonly string[]): string =>
    `__state.${segments.map((x) => DOMAIN_NAMES.python.prop(x)).join(".")}`;
  const rctx = { thisName: "__state" } as const;
  const nested = (stmts: readonly StmtIR[]): string =>
    stmts.length === 0
      ? `${indent}    pass`
      : stmts.map((b) => renderApplierStmt(b, `${indent}    `)).join("\n");
  switch (s.kind) {
    case "assign":
      return `${indent}${target(s.target.segments)} = ${renderPyExpr(s.value, rctx)}`;
    case "add":
      return `${indent}${target(s.target.segments)}.append(${renderPyExpr(s.value, rctx)})`;
    case "remove":
      return `${indent}${target(s.target.segments)} = [__item for __item in ${target(s.target.segments)} if __item != (${renderPyExpr(s.value, rctx)})]`;
    case "let":
      // Escaped like every `refKind: "let"` use site (`let from` → `from_`).
      return `${indent}${DOMAIN_NAMES.python.binding(s.name)} = ${renderPyExpr(s.expr, rctx)}`;
    case "expression":
      return `${indent}${renderPyExpr(s.expr, rctx)}`;
    case "if": {
      const head = `${indent}if ${renderPyExpr(s.cond, rctx)}:\n${nested(s.thenBody)}`;
      if (!s.elseBody) return head;
      return `${head}\n${indent}else:\n${nested(s.elseBody)}`;
    }
    case "precondition":
    case "requires":
    case "return":
    case "emit":
    case "call":
    case "variant-match":
      throw new Error(
        `python es-workflow applier: unexpected statement kind '${s.kind}' (appliers are pure folds)`,
      );
    case "append":
      // Phase ⑦ refuses an `observe` member on this target.
      throw new Error(
        "internal: an `append` statement reached a frozen emitter; phase ⑦ refuses `observe` on this target",
      );
    case "for-each":
      // Phase ⑦ refuses a `for` in an operation on this target.
      throw new Error("internal: a `for` in an operation reached a frozen emitter");
    default: {
      const _exhaustive: never = s;
      return _exhaustive;
    }
  }
}

/** The full fold block for one event-sourced workflow, emitted into
 *  `app/host/dispatch.py`: the `<Wf>State` class, per-applier fold functions, the
 *  `_apply_<wf>` dispatch, the `fold_<wf>` rehydrator, the stream load/append
 *  helpers, and the (de)serialisers. */
export function esWorkflowFoldBlock(
  wf: WorkflowIR,
  ctx: EnrichedBoundedContextIR,
  resolveStreamContext?: (name: string) => string | undefined,
): string {
  const T = esStateClass(wf);
  const corr = wf.correlationField as string;
  const corrId = corrIdClass(wf);
  const row = pyRef(
    vRow(esEventRow(wf, ctx, resolveStreamContext)),
    esEventRow(wf, ctx, resolveStreamContext),
  );
  const fns = esFns(wf);
  const fields = wf.stateFields ?? [];
  const eventNames = foldedEventNames(wf);
  const foldedEvents: EventIR[] = ctx.events.filter((e) => eventNames.includes(e.name));

  // State class — public attributes, keyword __init__ (correlation + required
  // first, optionals defaulting to None).
  const required = fields.filter((f) => !(f.optional || f.type.kind === "optional"));
  const optional = fields.filter((f) => f.optional || f.type.kind === "optional");
  const initParams = [
    ...required.map((f) => `${DOMAIN_NAMES.python.prop(f.name)}: ${pyStateType(f.type)}`),
    ...optional.map((f) => `${DOMAIN_NAMES.python.prop(f.name)}: ${pyStateType(f.type)} = None`),
  ].join(", ");
  const classBlock = lines(
    `class ${T}:`,
    `    def __init__(self, *, ${initParams}) -> None:`,
    ...fields.map(
      (f) =>
        `        self.${DOMAIN_NAMES.python.prop(f.name)} = ${DOMAIN_NAMES.python.prop(f.name)}`,
    ),
  );

  // Per-applier fold functions (param named after the applier binding, so the
  // body's `pr.amount` refs resolve) + the isinstance dispatch.
  const applierFns = (wf.appliers ?? []).flatMap((ap) => {
    const body = ap.statements.map((s) => renderApplierStmt(s, "    "));
    return [
      `def _apply_${DOMAIN_NAMES.python.stem(wf.name)}_${DOMAIN_NAMES.python.stem(ap.event)}(__state: ${T}, ${DOMAIN_NAMES.python.binding(ap.param)}: ${ap.event}) -> None:`,
      ...(body.length > 0 ? body : ["    pass"]),
      "",
    ];
  });
  const applyDispatch = lines(
    `def _apply_${DOMAIN_NAMES.python.stem(wf.name)}(state: ${T}, event: DomainEvent) -> None:`,
    ...(wf.appliers ?? []).flatMap((ap, i) => [
      `    ${i === 0 ? "if" : "elif"} isinstance(event, ${ap.event}):`,
      `        _apply_${DOMAIN_NAMES.python.stem(wf.name)}_${DOMAIN_NAMES.python.stem(ap.event)}(state, event)`,
    ]),
  );

  // Fold-from-zero: seed correlation key + typed zeros for required fields.
  const seeds = [
    `${DOMAIN_NAMES.python.prop(corr)}=${corrId}(key)`,
    ...required
      .filter((f) => f.name !== corr)
      .map((f) => `${DOMAIN_NAMES.python.prop(f.name)}=${esZeroFor(f.type, ctx)}`),
  ].join(", ");
  const foldFn = lines(
    `def ${fns.fold}(key: str, events: list[DomainEvent]) -> ${T}:`,
    `    state = ${T}(${seeds})`,
    "    for event in events:",
    `        _apply_${DOMAIN_NAMES.python.stem(wf.name)}(state, event)`,
    "    return state",
  );

  // Stream load (fold input) + gap-free append of the workflow's own events.
  const loadFn = lines(
    `async def ${fns.load}(session: AsyncSession, key: str) -> list[DomainEvent]:`,
    "    rows = (",
    `        await session.execute(`,
    `            ${SELECT}(${row})`,
    `            .where(${row}.stream_type == "${workflowStreamType(wf)}", ${row}.stream_id == key)`,
    `            .order_by(${row}.version)`,
    "        )",
    "    ).scalars().all()",
    `    return [_${DOMAIN_NAMES.python.stem(wf.name)}_row_to_event(row) for row in rows]`,
  );

  // Load-all: read every stream ordered by (stream_id, version), group by
  // stream_id, fold each — the instance-LIST read body, mirroring the
  // event-sourced aggregate repository's group-fold list.
  const loadAllFn = lines(
    `async def ${fns.loadAll}(session: AsyncSession) -> list[${T}]:`,
    "    rows = (",
    `        await session.execute(`,
    `            ${SELECT}(${row})`,
    `            .where(${row}.stream_type == "${workflowStreamType(wf)}")`,
    `            .order_by(${row}.stream_id, ${row}.version)`,
    "        )",
    "    ).scalars().all()",
    "    streams: dict[str, list[DomainEvent]] = {}",
    "    for row in rows:",
    `        streams.setdefault(row.stream_id, []).append(_${DOMAIN_NAMES.python.stem(wf.name)}_row_to_event(row))`,
    `    return [${fns.fold}(key, events) for key, events in streams.items()]`,
  );
  const appendFn = lines(
    `async def ${fns.append}(session: AsyncSession, key: str, events: list[DomainEvent]) -> None:`,
    "    if not events:",
    "        return",
    "    prior = (",
    `        await session.execute(`,
    `            ${SELECT}(${FUNC}.max(${row}.version)).where(`,
    `                ${row}.stream_type == "${workflowStreamType(wf)}", ${row}.stream_id == key`,
    "            )",
    "        )",
    "    ).scalar()",
    "    version = prior or 0",
    "    for event in events:",
    "        version += 1",
    "        await session.execute(",
    `            ${INSERT}(${row}).values(`,
    `                stream_type="${workflowStreamType(wf)}",`,
    "                stream_id=key,",
    "                version=version,",
    "                type=type(event).type,",
    `                data=_${DOMAIN_NAMES.python.stem(wf.name)}_event_to_data(event),`,
    `                occurred_at=${PY.datetime}.now(${PY.UTC}),`,
    "            )",
    "        )",
  );

  // Codec — reuses the aggregate event store's per-field converters.
  const rowToEvent = lines(
    `def _${DOMAIN_NAMES.python.stem(wf.name)}_row_to_event(row: ${row}) -> DomainEvent:`,
    `    data = ${PY.cast}(dict[str, object], row.data)`,
    ...foldedEvents.flatMap((ev, i) => [
      `    ${i === 0 ? "if" : "elif"} row.type == "${ev.name}":`,
      `        return ${ev.name}(${ev.fields.map((f) => `${DOMAIN_NAMES.python.prop(f.name)}=${fromData(f.name, f.type, ctx)}`).join(", ")})`,
    ]),
    `    raise ValueError(f"unknown ${wf.name} event type: {row.type}")`,
  );
  const eventToData = lines(
    `def _${DOMAIN_NAMES.python.stem(wf.name)}_event_to_data(event: DomainEvent) -> dict[str, object]:`,
    ...foldedEvents.flatMap((ev, i) => [
      `    ${i === 0 ? "if" : "elif"} isinstance(event, ${ev.name}):`,
      `        return {${ev.fields.map((f) => `"${f.name}": ${toData(`event.${DOMAIN_NAMES.python.prop(f.name)}`, f.type, ctx)}`).join(", ")}}`,
    ]),
    `    raise ValueError(f"unknown event: {type(event).__name__}")`,
  );

  return lines(
    classBlock,
    "",
    "",
    ...applierFns,
    applyDispatch,
    "",
    "",
    foldFn,
    "",
    "",
    loadFn,
    "",
    "",
    loadAllFn,
    "",
    "",
    appendFn,
    "",
    "",
    rowToEvent,
    "",
    "",
    eventToData,
  );
}

/** A typed zero for a required saga-state field at fold-from-zero. */
function esZeroFor(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  return pyStateZero(stateZero(t, ctx));
}
