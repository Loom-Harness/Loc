// The rows a context answers or pushes to a caller: one list, so every rule
// about a served field covers the same ones (`loom.sensitive-served-unmasked`,
// the frozen targets' refusal of a hidden row field).
//
//   - `aggregate`: its response record, wherever it is answered;
//   - `projection`: a folded projection's row, or a query-time one's columns;
//   - `workflow`: a workflow instance;
//   - `event`: one with a served exit, that is a push to browsers, a read of the
//     event stream it is stored in, or an open dead letter's payload.  An event
//     only folds, reactions and other deployables take is not served;
//   - `record`: a payload record or a value object a body answers with.  The
//     `<Agg>Response` record of an aggregate or a part is that row's own, and
//     listed for the fields the record alone tags.

import { DEAD_LETTER } from "../../util/builtin-type-names.js";
import type {
  BoundedContextIR,
  ContainmentIR,
  EntityPartIR,
  FieldIR,
  ProjectionIR,
  TypeIR,
} from "../types/loom-ir.js";
import { isMaterializedProjection } from "../types/projection.js";
import { realtimeEventTypes } from "../util/channels.js";
import { carriedKeys, eventKey, listenedEvents } from "../util/event-key.js";
import { fieldMask } from "../util/mask-of.js";
import { findValueObjectInScope } from "../util/reachable-types.js";
import { emitsInstanceRoutes } from "../util/workflow-instances.js";
import { ephemeralOnlyEvents } from "./channel-plan.js";
import { eventStreamReadAggregates } from "./event-stream.js";
import { gatheredRead, joinedMembers, maskCovers, producerReadContract } from "./gathered-read.js";

/** One served row, with the fields its owner declares.  A field the read
 *  leaves out (`internal`, `secret`) is among them: a rule judges it by its
 *  modifier. */
export interface ServedRow {
  readonly kind: "aggregate" | "projection" | "queryProjection" | "workflow" | "event" | "record";
  readonly name: string;
  readonly fields: readonly FieldIR[];
  readonly contains?: readonly ContainmentIR[];
  readonly parts?: readonly EntityPartIR[];
}

/** Every row `ctx` serves.  `contexts`: the system's, whose listeners decide
 *  which events are delivered durably and so can end up a dead letter. */
export function servedRows(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[] = [ctx],
): ServedRow[] {
  const events = servedEvents(ctx, contexts);
  return [
    ...ctx.aggregates.map((a) => ({
      kind: "aggregate" as const,
      name: a.name,
      fields: a.fields,
      contains: a.contains,
      parts: a.parts,
    })),
    ...ctx.projections.map((p) =>
      isMaterializedProjection(p)
        ? { kind: "projection" as const, name: p.name, fields: p.stateFields }
        : { kind: "queryProjection" as const, name: p.name, fields: columns(p, ctx, contexts) },
    ),
    ...ctx.workflows.filter(emitsInstanceRoutes).map((w) => ({
      kind: "workflow" as const,
      name: w.name,
      fields: w.stateFields ?? [],
    })),
    ...ctx.events
      .filter((e) => events.has(eventKey(ctx.name, e.name)))
      .map((e) => ({ kind: "event" as const, name: e.name, fields: e.fields })),
    ...answeredRecords(ctx),
  ];
}

/** A query-time projection's columns.  One computed from a masked member of a
 *  joined aggregate comes back redacted (`producerReadContract`), so it carries
 *  that member's mask here. */
function columns(
  p: ProjectionIR,
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): FieldIR[] {
  const q = p.query;
  if (!q) return [...p.stateFields];
  const joins = gatheredRead(p, ctx, { contexts }).filter((s) => s.role === "join");
  return p.stateFields.map((f) => {
    const selects = (q.selects ?? []).filter((s) => s.field === f.name);
    const own = { ...p, query: { ...q, selects, joins: [] } };
    // A column computed from a masked member of the source it is read from is redacted too.
    const redacted = q.rowMasks?.find((m) => m.field === f.name)?.seenWhen;
    if (redacted) return { ...f, maskUnless: redacted };
    const mask = joins
      .flatMap((s) => {
        const read = joinedMembers(own, s.alias ?? "");
        return producerReadContract(s).masks.filter((m) => read.some((r) => maskCovers(m, r)));
      })
      .at(0)?.seenWhen;
    return mask ? { ...f, maskUnless: mask } : f;
  });
}

/** The events, by key, whose dead letters `ctx` serves.  A dead letter is closed to
 *  everybody until a `read DeadLetter` line opens it, and only a durably
 *  delivered event is parked as one.  The context that holds the line is the
 *  one that reads the parked rows, whichever context declares the event. */
export function deadLetterEvents(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): ReadonlySet<string> {
  const open =
    ctx.aggregates.some((a) => a.builtin && a.name === DEAD_LETTER) &&
    ctx.policyReadGates.some((g) => g.aggregate === DEAD_LETTER);
  if (!open) return new Set();
  const delivered = contexts.flatMap((c) => [...listenedEvents(c), ...carriedKeys(c, () => true)]);
  const lossy = ephemeralOnlyEvents(contexts);
  return new Set(delivered.filter((key) => !lossy.has(key)));
}

/** The events of `ctx`, by key, with at least one served exit. */
function servedEvents(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
): ReadonlySet<string> {
  const own = (event: string): string => eventKey(ctx.name, event);
  const out = new Set([...realtimeEventTypes(ctx)].map(own));
  const streams = eventStreamReadAggregates(ctx);
  // A stream read answers the events its aggregate folds.
  for (const a of ctx.aggregates)
    if (streams.has(a.name)) for (const { event } of a.appliers) out.add(own(event));
  for (const ev of deadLetterEvents(ctx, contexts)) out.add(ev);
  return out;
}

/** The records and value objects a body of `ctx` answers with.  A record's
 *  field holds no other record but an aggregate's or a part's own, so the
 *  answer's type names them all. */
function answeredRecords(ctx: BoundedContextIR): ServedRow[] {
  const out = new Map<string, ServedRow>();
  for (const e of ctx.aggregates.flatMap((a) => [a, ...a.parts])) {
    const record = ctx.payloads.find((p) => p.name === `${e.name}Response`);
    if (!record) continue;
    const fields = taggedOnTheRecord(record.fields, e.fields);
    out.set(record.name, { kind: "record", name: record.name, fields });
  }
  const visit = (t: TypeIR): void => {
    switch (t.kind) {
      case "optional":
        visit(t.inner);
        return;
      case "array":
        visit(t.element);
        return;
      case "genericInstance":
        visit(t.arg);
        return;
      case "union":
        for (const v of t.variants) visit(v);
        return;
      case "valueobject": {
        const vo = findValueObjectInScope(ctx, t.name);
        if (vo) out.set(vo.name, { kind: "record", name: vo.name, fields: vo.fields });
        return;
      }
      case "entity": {
        const record = ctx.payloads.find((p) => p.name === t.name && p.kind !== "event");
        if (!record || out.has(record.name)) return;
        out.set(record.name, { kind: "record", name: record.name, fields: record.fields });
        for (const v of record.variants ?? []) visit(v);
        return;
      }
      default:
        return;
    }
  };
  const answers: readonly { returnType?: TypeIR }[] = [
    ...(ctx.queryHandlers ?? []),
    ...(ctx.commandHandlers ?? []),
    ...ctx.workflows.flatMap((w) => w.creates ?? []),
    ...ctx.aggregates.flatMap((a) => a.operations.filter((o) => o.visibility === "public")),
  ];
  for (const { returnType } of answers) if (returnType) visit(returnType);
  return [...out.values()];
}

/** The fields of an `<Agg>Response` record that carry a tag their source does
 *  not, under the source's own access and mask, which the serializer applies. */
function taggedOnTheRecord(fields: readonly FieldIR[], source: readonly FieldIR[]): FieldIR[] {
  return fields.flatMap((f) => {
    const from = source.find((s) => s.name === f.name);
    if (!f.sensitivity?.length || from?.sensitivity?.length) return [];
    const mask = from && fieldMask(from);
    return [mask ? { ...f, maskUnless: mask } : f];
  });
}
