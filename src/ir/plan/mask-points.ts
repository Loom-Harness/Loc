// The mask points of an entry: every place a value the entry answers with
// leaves the service, named with the declaration whose `mask unless` fields
// it can carry.
//
// `mask unless` redacts a field at the read boundary.  The guarantee holds only
// if every path a field's value leaves by is a mask point, and every mask
// point either redacts or is refused in phase ⑦.  So the paths are listed
// once, here, per entry (`Entry.maskPoints`), and the one question a reader
// asks of a path — "does it redact?" — is answered here too
// (`aggregateWireMasked`, `responseMaskedFields`).  A backend renders the redaction;
// it does not decide where it applies
// (`test/system/mask-point-census.test.ts`).
//
// The paths:
//   - `response` — an aggregate's response record, wherever it is answered:
//     the by-id read, a list, a find, a paged read, an operation that returns
//     its row, a handler or workflow that returns one;
//   - `history` — the change entries of an aggregate's history read;
//   - `projectionSource` / `projectionJoin` — a projection read's `from`
//     source and each joined aggregate;
//   - `projectionRows` — a folded projection's own rows;
//   - `workflowInstance` — a workflow's instance rows;
//   - `eventStream` — an event-sourced row's stored events, read as a page;
//   - `deadLetter` — a parked delivery's `payload`, the event's stored wire,
//     redacted per event by `eventPayloadMasks`;
//   - `eventFrame` — an event relayed on the live-events stream.
//
// A value that leaves with no principal (a log line, an exception's text) is
// the inspect sink, decided per field by `fieldRedactedInInspect`.

import {
  carriesFieldMask,
  fieldRedactedInInspect,
  functionMask,
  maskedReadPredicates,
  secretToAll,
} from "../enrich/mask-members.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EntityPartIR,
  EventIR,
  ExprIR,
  FieldIR,
  PayloadIR,
  TypeIR,
  ValueObjectIR,
} from "../types/loom-ir.js";
import { fieldMask, type MaskedWireField, maskedWireFields } from "../util/mask-of.js";
import { responseWireFor } from "../util/response-wire.js";
import { ruleParamRefs } from "../util/rule-params.js";
import { forApiRead, isNeverRead, reachesHiddenValueObjectField } from "../util/wire-access.js";

export type MaskPoint = MaskPlace & {
  /** The query-time projection the rows are read through: what its `select`
   *  takes is all that leaves of them. */
  readonly through?: { readonly context: string; readonly projection: string };
};

type MaskPlace =
  | {
      readonly kind: "response" | "history" | "projectionSource" | "projectionJoin";
      readonly context: string;
      readonly aggregate: string;
    }
  | { readonly kind: "projectionRows"; readonly context: string; readonly projection: string }
  | { readonly kind: "workflowInstance"; readonly context: string; readonly workflow: string }
  | { readonly kind: "eventStream"; readonly context: string; readonly aggregate: string }
  | {
      readonly kind: "eventFrame" | "deadLetter";
      readonly context: string;
      readonly event: string;
    };

export type MaskPointKind = MaskPoint["kind"];

/** Whether an entry kind answers with values that can carry a mask: always,
 *  the ones its body returns (possibly none), or never. */
export type EntryMasks = "always" | "body" | "none";

/** True when an aggregate's wire redacts: it carries a `mask unless` field on
 *  the root or on a contained part.  The answer for every `response` and
 *  `history` point of the aggregate, and the gate each backend takes before
 *  it picks its masked serializer over its plain one. */
export function aggregateWireMasked(agg: {
  fields: readonly FieldIR[];
  parts?: readonly EntityPartIR[];
}): boolean {
  return carriesFieldMask(agg);
}

/** A member of an aggregate a read of its ROW redacts. */
export interface ReadMask {
  name: string;
  /** The predicate the caller must satisfy to see the member. */
  seenWhen: ExprIR;
  /** The member is a `function`, read by calling it. */
  call?: true;
}

/** What a read of `agg`'s row redacts, for a reader that takes members off the
 *  row itself (a projection's join) rather than off the response record: every
 *  masked field, and every `derived` and `function` computed from one, in the
 *  record or not.  Empty for a mask-free aggregate. */
export function readMasks(agg: AggregateIR): ReadMask[] {
  if (!aggregateWireMasked(agg)) return [];
  const members = [...maskedReadPredicates(agg)].map(([name, seenWhen]) => ({
    name,
    seenWhen,
  }));
  const functions = agg.functions.flatMap((f) => {
    const seenWhen = functionMask(agg, f);
    return seenWhen ? [{ name: f.name, seenWhen, call: true as const }] : [];
  });
  return [...members, ...functions];
}

/** The root fields of an aggregate's response record a `response` point
 *  redacts: each `mask unless` field, and each `derived` computed from one.  A
 *  contained part's are reached through `responseMaskPlan`. */
export function responseMaskedFields(
  agg: Parameters<typeof responseWireFor>[1],
  payloads: readonly PayloadIR[],
): MaskedWireField[] {
  return maskedWireFields(responseWireFor(payloads, agg));
}

/** The fields of a folded projection's rows a `projectionRows` point redacts:
 *  each `mask unless` field the projection declares.  One no read discloses is
 *  not in the row at all. */
export function projectionRowMasks(p: {
  stateFields: readonly FieldIR[];
}): { readonly name: string; readonly pred: ExprIR }[] {
  return forApiRead(p.stateFields).flatMap((f) => {
    const pred = fieldMask(f);
    return pred ? [{ name: f.name, pred }] : [];
  });
}

/** The members of `ent` whose value no log line may show: a field `inspect`
 *  redacts, and one that holds a value object or a part with such a field. */
export function unprintedMembers(
  ent: Pick<AggregateIR, "fields" | "contains">,
  valueObjects: readonly ValueObjectIR[],
  parts: readonly EntityPartIR[],
): ReadonlySet<string> {
  const holders = new Map<
    string,
    Pick<AggregateIR, "fields"> & Partial<Pick<AggregateIR, "contains">>
  >([...valueObjects, ...parts].map((h) => [h.name, h] as const));
  const named = (t: TypeIR): string | undefined =>
    t.kind === "optional"
      ? named(t.inner)
      : t.kind === "array"
        ? named(t.element)
        : t.kind === "valueobject" || t.kind === "entity"
          ? t.name
          : undefined;
  const hides = (f: FieldIR, seen: ReadonlySet<string>): boolean =>
    fieldRedactedInInspect(f) || inside(named(f.type), seen);
  const inside = (name: string | undefined, seen: ReadonlySet<string>): boolean => {
    const holder = name === undefined || seen.has(name) ? undefined : holders.get(name);
    if (!holder) return false;
    const next = new Set([...seen, name!]);
    return (
      holder.fields.some((f) => hides(f, next)) ||
      (holder.contains ?? []).some((c) => inside(c.partName, next))
    );
  };
  const none = new Set<string>();
  return new Set([
    ...ent.fields.filter((f) => hides(f, none)).map((f) => f.name),
    ...ent.contains.filter((c) => inside(c.partName, none)).map((c) => c.name),
  ]);
}

/** One value a refused rule echoes in the `params` of its answer. */
export interface EchoedParam {
  name: string;
  ref: ExprIR & { kind: "ref" };
  /** The predicate the caller must satisfy for the value to be there. */
  seenWhen?: ExprIR;
}

/** What `rule` echoes when it refuses, `owner` being the entity whose members
 *  it reads.  A parameter is what the caller sent, not a row's value, so no
 *  mask applies to one; a masked value passed as one is refused
 *  (`loom.mask-flow#echoed`).  A member that is a `secret`, or computed from
 *  one, is answered to nobody and left out. */
export function echoedParams(
  rule: Parameters<typeof ruleParamRefs>[0],
  owner?: Parameters<typeof maskedReadPredicates>[0],
): EchoedParam[] {
  const masks = owner ? maskedReadPredicates(owner) : undefined;
  const secrets = owner ? maskedReadPredicates(owner, secretToAll) : undefined;
  return ruleParamRefs(rule).flatMap(({ name, ref }) => {
    const ofRow = ref.refKind !== "param";
    if (ofRow && secrets?.has(name)) return [];
    const seenWhen = ofRow ? masks?.get(name) : undefined;
    return [{ name, ref, ...(seenWhen ? { seenWhen } : {}) }];
  });
}

/** One event's `mask unless` fields, as a payload carrying it is redacted. */
export interface EventPayloadMask {
  readonly event: string;
  readonly fields: readonly { readonly name: string; readonly pred: ExprIR }[];
}

/** The masked fields of every event `ctx` declares, for a read that answers an
 *  event's stored payload (a dead letter's `payload`): each such field is
 *  null unless its predicate holds for the caller, exactly as the field would
 *  be on any other wire.  Events with no masked field are absent. */
export function eventPayloadMasks(ctx: { events: readonly EventIR[] }): EventPayloadMask[] {
  return ctx.events.flatMap((e) => {
    const fields = e.fields.flatMap((f) => {
      const pred = fieldMask(f);
      return pred ? [{ name: f.name, pred }] : [];
    });
    return fields.length > 0 ? [{ event: e.name, fields }] : [];
  });
}

/** The fields of every event `ctx` declares that no read discloses
 *  (`internal`, `secret`), for the same reads: they leave them out.  Events
 *  with none are absent. */
export function eventHiddenFields(ctx: {
  events: readonly EventIR[];
}): { readonly event: string; readonly fields: readonly string[] }[] {
  return ctx.events.flatMap((e) => {
    const fields = e.fields.filter(isNeverRead).map((f) => f.name);
    return fields.length > 0 ? [{ event: e.name, fields }] : [];
  });
}

/** The fields of each carried event a browser push omits: a `mask unless`
 *  field, or one no read discloses.  A push has no caller to evaluate a mask
 *  for, so the frame leaves the field out and the ui refetches through the
 *  authorized read.  A `sensitive(...)` field of a pushed event declares one of
 *  the two (`loom.sensitive-served-unmasked`).  Events with no such field are
 *  absent. */
export function realtimeFrameOmittedFields(
  ctx: { events: readonly EventIR[] },
  carried: ReadonlySet<string>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const ev of ctx.events) {
    if (!carried.has(ev.name)) continue;
    const names = ev.fields
      .filter((f) => fieldMask(f) !== undefined || isNeverRead(f))
      .map((f) => f.name);
    if (names.length > 0) out[ev.name] = names;
  }
  return out;
}

/** The events of `contexts` any value of which a log line may hold: none of their fields,
 *  nor one inside them, is redacted where nobody asks who reads (`fieldRedactedInInspect`).
 *  While another event is handled, no log line holds the text of a failure. */
export function eventsLoggedInFull(contexts: readonly BoundedContextIR[]): EventIR[] {
  const redacted = (f: unknown): boolean => fieldRedactedInInspect(f as FieldIR);
  const valueObjects = contexts.flatMap((c) => c.valueObjects);
  const records = contexts.flatMap((c) => c.payloads);
  const open = (f: FieldIR): boolean =>
    !redacted(f) && !reachesHiddenValueObjectField(f.type, valueObjects, records, redacted);
  return contexts.flatMap((c) => c.events.filter((e) => e.fields.every(open)));
}
