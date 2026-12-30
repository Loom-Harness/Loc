// ---------------------------------------------------------------------------
// Stored events — the shapes of the events a context's event log holds, and
// whether a later shape still reads what an earlier one wrote.
//
// An event-sourced aggregate (`persistedAs: eventLog`) and an `eventSourced`
// workflow keep their state AS their events: the rows are never rewritten, so
// every payload ever appended is read by the current model.  The migration
// chain records each stored event's shape in its snapshot, and the
// breaking-for-data gate (`loom.migration-stored-event`) refuses a change
// under which an old payload no longer reads.  A published event that is not
// stored is under no such rule.
// ---------------------------------------------------------------------------

import type {
  BoundedContextIR,
  EnrichedBoundedContextIR,
  ExprIR,
  FieldIR,
  TableRenameIntentIR,
  TypeIR,
} from "../types/loom-ir.js";
import type {
  StoredEventShape,
  StoredFieldShape,
  StoredTypeShape,
} from "../types/migrations-ir.js";
import { enumPool, valueObjectPool } from "../util/reachable-types.js";
import { bareValueName } from "../util/renamed-declarations.js";
import { resolveTableStepTarget } from "../util/table-step-target.js";
import { workflowStreamType } from "./event-log.js";

/** The names of the events `ctx`'s log holds: the ones an event-sourced
 *  aggregate or workflow folds. */
export function storedEventNames(ctx: BoundedContextIR): string[] {
  const appliers = [
    ...ctx.aggregates.filter((a) => a.persistedAs === "eventLog").map((a) => a.appliers ?? []),
    ...ctx.workflows.filter((w) => w.eventSourced).map((w) => w.appliers),
  ];
  return [...new Set(appliers.flatMap((as) => as.map((a) => a.event)))].sort();
}

/** The streams `ctx`'s log holds, as its rows' `stream_type` names them. */
export function eventStreams(ctx: BoundedContextIR): string[] {
  return [
    ...ctx.aggregates.filter((a) => a.persistedAs === "eventLog").map((a) => a.name),
    ...ctx.workflows.filter((w) => w.eventSourced).map(workflowStreamType),
  ].sort();
}

/** The recorded streams of each context whose log no table step carries on and
 *  no declaration reads: `was` is what the baselines hold.  A context that
 *  recorded none is not judged. */
export function orphanedStreams(
  contexts: readonly BoundedContextIR[],
  was: ReadonlyMap<string, readonly string[]>,
  steps: readonly TableRenameIntentIR[],
): Map<string, string[]> {
  const carried = (context: string, stream: string): boolean =>
    steps.some((step) => {
      if (step.from !== stream) return false;
      const to = resolveTableStepTarget(contexts, step);
      return (
        to.ok &&
        (step.fromContext ?? to.target.ctx.name) === context &&
        eventStreams(to.target.ctx).includes(to.target.name)
      );
    });
  return new Map(
    [...was].map(([context, streams]) => {
      const ctx = contexts.find((c) => c.name === context);
      const now = new Set(ctx ? eventStreams(ctx) : []);
      return [context, streams.filter((s) => !now.has(s) && !carried(context, s))] as const;
    }),
  );
}

/** Whether a default reads the same on every replay: a literal other than
 *  `now()`, its negation, an enum value, or an empty list. */
export function isConstantDefault(e: ExprIR): boolean {
  switch (e.kind) {
    case "literal":
      return e.lit !== "now";
    case "ref":
      return e.refKind === "enum-value";
    case "unary":
      return e.operand.kind === "literal" && isConstantDefault(e.operand);
    case "list":
      return e.elements.length === 0;
    default:
      return false;
  }
}

/** A constant default, spelled for the snapshot.  `undefined` for no default.
 *  Only constants reach here (`loom.event-default-not-constant`). */
function defaultText(e: ExprIR | undefined): string | undefined {
  if (!e) return undefined;
  switch (e.kind) {
    case "literal":
      return `${e.lit}:${e.value}`;
    case "ref":
      return `${e.refKind}:${e.name}`;
    case "unary":
      return `${e.op}${defaultText(e.operand)}`;
    case "list":
      return `[${e.elements.map(defaultText).join(",")}]`;
    default:
      return e.kind;
  }
}

function fieldShape(
  f: FieldIR,
  ctx: EnrichedBoundedContextIR,
  seen: ReadonlySet<string>,
): StoredFieldShape {
  const optional = f.optional || f.type.kind === "optional";
  const type = f.type.kind === "optional" ? f.type.inner : f.type;
  const text = defaultText(f.default);
  return {
    name: f.name,
    type: typeShape(type, ctx, seen),
    ...(optional ? { optional: true as const } : {}),
    ...(text !== undefined ? { default: text } : {}),
  };
}

/** A field type as it is written into the JSON payload: value objects and
 *  records expanded, so a change inside one is seen. */
function typeShape(
  t: TypeIR,
  ctx: EnrichedBoundedContextIR,
  seen: ReadonlySet<string>,
): StoredTypeShape {
  switch (t.kind) {
    case "primitive":
      return { kind: "scalar", name: t.name };
    case "id":
      return { kind: "scalar", name: `${t.targetName} id` };
    case "enum": {
      const e = enumPool(ctx).find((x) => x.name === t.name);
      return { kind: "enum", name: bareValueName(t.name), values: e ? [...e.values] : [] };
    }
    case "valueobject":
    case "entity": {
      if (seen.has(t.name)) return { kind: "scalar", name: bareValueName(t.name) };
      const fields =
        t.kind === "valueobject"
          ? valueObjectPool(ctx).find((v) => v.name === t.name)?.fields
          : (ctx.payloads.find((p) => p.name === t.name)?.fields ??
            ctx.events.find((e) => e.name === t.name)?.fields);
      if (!fields) return { kind: "scalar", name: bareValueName(t.name) };
      const inner = new Set(seen).add(t.name);
      return {
        kind: "record",
        name: bareValueName(t.name),
        fields: fields.map((f) => fieldShape(f, ctx, inner)),
      };
    }
    case "array":
      return { kind: "array", element: typeShape(t.element, ctx, seen) };
    case "optional":
      return typeShape(t.inner, ctx, seen);
    case "genericInstance":
      return { kind: "array", element: typeShape(t.arg, ctx, seen) };
    case "union":
      return {
        kind: "scalar",
        name: t.variants.map((v) => JSON.stringify(typeShape(v, ctx, seen))).join(" or "),
      };
    default:
      return { kind: "scalar", name: t.kind };
  }
}

/** The shape of a value stored as JSON outside the event log. */
export function storedTypeShape(t: TypeIR, ctx: EnrichedBoundedContextIR): StoredTypeShape {
  return typeShape(t, ctx, new Set());
}

/** The shapes of the events `ctx`'s log holds, by event name. */
export function storedEventShapes(ctx: EnrichedBoundedContextIR): StoredEventShape[] {
  return storedEventNames(ctx).flatMap((name) => {
    const event = ctx.events.find((e) => e.name === name);
    return event ? [{ name, fields: event.fields.map((f) => fieldShape(f, ctx, new Set())) }] : [];
  });
}

/** `next` as the chain records it after `prev`: a field some stored payload
 *  may lack — added after its event was first recorded — stays marked
 *  `added`, in this generation and every later one. */
export function recordedStoredEvents(
  prev: readonly StoredEventShape[] | undefined,
  next: readonly StoredEventShape[],
): StoredEventShape[] {
  const merge = (
    before: readonly StoredFieldShape[],
    after: readonly StoredFieldShape[],
  ): StoredFieldShape[] =>
    after.map((f) => {
      const old = before.find((o) => o.name === f.name);
      const type = old ? mergeType(old.type, f.type) : f.type;
      return !old || old.added ? { ...f, type, added: true as const } : { ...f, type };
    });
  const mergeType = (before: StoredTypeShape, after: StoredTypeShape): StoredTypeShape => {
    if (before.kind === "record" && after.kind === "record") {
      return { ...after, fields: merge(before.fields, after.fields) };
    }
    if (before.kind === "array" && after.kind === "array") {
      return { kind: "array", element: mergeType(before.element, after.element) };
    }
    return after;
  };
  return next.map((e) => {
    const old = prev?.find((o) => o.name === e.name);
    return old ? { name: e.name, fields: merge(old.fields, e.fields) } : e;
  });
}

function spell(t: StoredTypeShape): string {
  if (t.kind === "array") return `${spell(t.element)}[]`;
  return t.name;
}

/** Why a payload written under `before` no longer reads as `after`. */
function typeViolations(path: string, before: StoredTypeShape, after: StoredTypeShape): string[] {
  if (before.kind === "array" && after.kind === "array") {
    return typeViolations(path, before.element, after.element);
  }
  if (before.kind === "enum" && after.kind === "enum" && before.name === after.name) {
    return before.values
      .filter((v) => !after.values.includes(v))
      .map((v) => `${path}: enum value ${v} removed`);
  }
  // A value object or record may be renamed: the payload holds its fields, not
  // its name.  A nested addition must be optional — the replay fills a default
  // for the event's own fields only.
  if (before.kind === "record" && after.kind === "record") {
    return fieldViolations(path, before.fields, after.fields, false);
  }
  if (before.kind === after.kind && before.kind === "scalar" && spell(before) === spell(after)) {
    return [];
  }
  return [`${path}: retyped from ${spell(before)} to ${spell(after)}`];
}

function fieldViolations(
  path: string,
  before: readonly StoredFieldShape[],
  after: readonly StoredFieldShape[],
  defaultsRead: boolean,
): string[] {
  const out: string[] = [];
  for (const old of before) {
    const now = after.find((f) => f.name === old.name);
    const at = `${path}.${old.name}`;
    if (!now) {
      out.push(`${at}: removed or renamed`);
      continue;
    }
    out.push(...typeViolations(at, old.type, now.type));
    if (old.optional && !now.optional) out.push(`${at}: optional became required`);
    if (old.added && !now.optional && (old.optional || old.default !== undefined)) {
      // Payloads older than the field lack it, and read its default.  A field
      // recorded with neither was acknowledged: no log holds an older payload.
      if (now.default === undefined) out.push(`${at}: the default older payloads read is gone`);
      else if (old.default !== undefined && old.default !== now.default) {
        out.push(`${at}: the default older payloads read changed`);
      }
    }
  }
  for (const f of after) {
    if (before.some((o) => o.name === f.name)) continue;
    if (f.optional || (defaultsRead && f.default !== undefined)) continue;
    out.push(
      `${path}.${f.name}: added, and neither optional${defaultsRead ? " nor defaulted" : ""}`,
    );
  }
  return out;
}

/** Every way an event log written under `before` no longer reads under
 *  `after` — empty when the change is compatible. */
export function eventCompatibility(
  before: readonly StoredEventShape[],
  after: readonly StoredEventShape[],
): string[] {
  return before.flatMap((old) => {
    const now = after.find((e) => e.name === old.name);
    return now
      ? fieldViolations(old.name, old.fields, now.fields, true)
      : [`${old.name}: no longer declared and applied, while the log may hold it`];
  });
}

/** `t` with every `X id` whose X a table step renamed spelled with its new
 *  name. */
function renameIds(t: StoredTypeShape, ids: ReadonlyMap<string, string>): StoredTypeShape {
  switch (t.kind) {
    case "scalar":
      return { ...t, name: ids.get(t.name) ?? t.name };
    case "record":
      return { ...t, fields: t.fields.map((f) => ({ ...f, type: renameIds(f.type, ids) })) };
    case "array":
      return { kind: "array", element: renameIds(t.element, ids) };
    case "enum":
      return t;
  }
}

/** Each context's recorded stored events as this generation's table steps
 *  (`A.Old -> B.New`) leave them: a moved stream's events arrive in the new
 *  context's log and leave the old one's, and an `X id` follows a renamed X.
 *  Once a step is recorded the baselines hold neither, so it changes nothing. */
export function movedStoredEvents(
  contexts: readonly BoundedContextIR[],
  baselines: ReadonlyMap<string, readonly StoredEventShape[]>,
  steps: readonly TableRenameIntentIR[],
): Map<string, StoredEventShape[]> {
  const ids = new Map(
    steps.filter((s) => s.from !== s.to).map((s) => [`${s.from} id`, `${s.to} id`]),
  );
  const out = new Map(
    [...baselines].map(([context, events]) => [
      context,
      events.map((e) => ({
        name: e.name,
        fields: e.fields.map((f) => ({ ...f, type: renameIds(f.type, ids) })),
      })),
    ]),
  );
  for (const step of steps) {
    if (step.fromContext === undefined || step.fromContext === step.toContext) continue;
    const resolved = resolveTableStepTarget(contexts, step);
    if (!resolved.ok) continue;
    const { ctx, name } = resolved.target;
    const appliers =
      ctx.aggregates.find((a) => a.name === name && a.persistedAs === "eventLog")?.appliers ??
      ctx.workflows.find((w) => w.name === name && w.eventSourced)?.appliers ??
      [];
    const source = out.get(step.fromContext) ?? [];
    const sourceContext = contexts.find((c) => c.name === step.fromContext);
    const stays = new Set(sourceContext ? storedEventNames(sourceContext) : []);
    for (const event of new Set(appliers.map((a) => a.event))) {
      const shape = source.find((e) => e.name === event);
      if (!shape) continue;
      const target = out.get(ctx.name) ?? [];
      if (!target.some((e) => e.name === event)) out.set(ctx.name, [...target, shape]);
      if (!stays.has(event)) {
        out.set(
          step.fromContext,
          (out.get(step.fromContext) ?? []).filter((e) => e.name !== event),
        );
      }
    }
  }
  return out;
}
