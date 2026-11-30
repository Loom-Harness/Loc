// The mask points of an entry: every place a value the entry answers with
// leaves the service, named with the declaration whose `mask unless` fields
// it can carry.
//
// `mask unless` redacts a field at the read boundary.  The guarantee holds only
// if every path a field's value leaves by is a mask point, and every mask
// point either redacts or is refused in phase ⑦.  So the paths are listed
// once, here, per entry (`Entry.maskPoints`), and the one question a reader
// asks of a path — "does it redact?" — is answered here too
// (`aggregateWireMasked`, `maskPointApplies`).  A backend renders the redaction;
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
//   - `eventFrame` — an event relayed on the live-events stream.
//
// A value that leaves with no principal (a log line, an exception's text) is
// the inspect sink, decided per field by `fieldRedactedInInspect`.

import { carriesFieldMask, maskLaunderingEvents } from "../enrich/mask-taint.js";
import type {
  BoundedContextIR,
  EntityPartIR,
  FieldIR,
  PayloadIR,
  WireField,
} from "../types/loom-ir.js";
import { responseWireFor } from "../util/response-wire.js";

export type MaskPoint =
  | {
      readonly kind: "response" | "history" | "projectionSource" | "projectionJoin";
      readonly context: string;
      readonly aggregate: string;
    }
  | { readonly kind: "projectionRows"; readonly context: string; readonly projection: string }
  | { readonly kind: "workflowInstance"; readonly context: string; readonly workflow: string }
  | { readonly kind: "eventFrame"; readonly context: string; readonly event: string };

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

/** The root fields of an aggregate's response record a `response` point
 *  redacts: each `mask unless` field, and each `derived` computed from one.  A
 *  contained part's are reached through `responseMaskPlan`. */
export function responseMaskedFields(
  agg: Parameters<typeof responseWireFor>[1],
  payloads: readonly PayloadIR[],
): WireField[] {
  return responseWireFor(payloads, agg).filter((wf) => wf.maskUnless !== undefined);
}

/** True when the values leaving at `point` can carry a `mask unless` field:
 *  the point must redact (or the path must be refused in phase ⑦). */
export function maskPointApplies(point: MaskPoint, contexts: readonly BoundedContextIR[]): boolean {
  const ctx = contexts.find((c) => c.name === point.context);
  if (!ctx) return false;
  // An event carries a masked value when some producer's emit reads one.
  const laundered = (event: string): boolean =>
    contexts.some((c) => maskLaunderingEvents(c).has(event));
  switch (point.kind) {
    case "response":
    case "history":
    case "projectionSource":
    case "projectionJoin": {
      const agg = ctx.aggregates.find((a) => a.name === point.aggregate);
      return !!agg && aggregateWireMasked(agg);
    }
    case "eventFrame":
      return laundered(point.event);
    case "projectionRows":
      return (
        (ctx.projections ?? [])
          .find((p) => p.name === point.projection)
          ?.handlers.some((h) => laundered(h.event)) ?? false
      );
    case "workflowInstance":
      // An instance row holds what the workflow's steps stored, which can be
      // read from any aggregate of its context.
      return ctx.aggregates.some(aggregateWireMasked);
    default: {
      const never: never = point;
      return never;
    }
  }
}
