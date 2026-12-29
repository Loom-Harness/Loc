// Phase ⑥ stream-tenancy fact — where an event-sourced `tenantOwned`
// aggregate keeps its tenant, and which read restrictions its stream reads
// apply.
//
// An event-sourced aggregate (`persistedAs: eventLog`) has no state row to
// carry a `tenantId` column: its truth is its stream in the per-context
// `<ctx>_events` log.  So the tenant lives ON THE STREAM, as METADATA of every
// stored event — the `tenant_id` column of the event-log row (and the
// `tenantid` extension attribute of the CloudEvents channel envelope) — never
// in an event payload, which stays pure domain data.
//
//   - Stamped once, when the stream is created: the creation command's
//     append takes the `tenantOwned` capability's `onCreate` stamp
//     (`tenantId := currentUser.<claim>`) from the request principal.  Every later append copies the stream's
//     tenant forward from the loaded aggregate, never from the caller.
//   - Folded back: a load hydrates the aggregate's `tenantId` field (the
//     capability's internal field) from the stream's metadata, so
//     the folded instance answers exactly like a `tenantOwned` row.
//   - Scoped: every stream load, list and append-load applies the tenancy
//     restrictions of the aggregate's `readScope` fact, rendered over the
//     metadata column — the same predicate a `tenantOwned` table applies over
//     its own column, because the metadata column carries the same field
//     name.  A foreign tenant's by-id load finds no stream (404), its list
//     never sees one, and it can't append to one it cannot load.
//
// The fact is DERIVED, never stamped: a pure function of the aggregate's
// `capabilities`, `persistedAs`, `contextStamps` and read scope.

import { RUNTIME_ROW_TENANT } from "../../util/tenant-names.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ContextStampAssignmentIR,
  EventIR,
} from "../types/loom-ir.js";
import type { AggPool } from "../util/inheritance.js";
import { tenantField, tenantFieldName } from "../util/tenant-field.js";
import { eventsCarryRowTenant, hasTenantOwned } from "../util/tenant-stance.js";
import { type ReadRestriction, type ReadScopeOptions, readScopeFor } from "./read-scope.js";

/** One tenant metadata slot of a stored event: the aggregate field it folds
 *  into and the event-log column that stores it. */
export interface StreamTenantMetadataField {
  /** The tenant field of the aggregate, and the property of the stored event. */
  field: string;
  /** The event-log column (`tenant_id`). */
  column: string;
}

const metadataIn = (field: string): readonly StreamTenantMetadataField[] => [
  { field, column: "tenant_id" },
];

/** The tenant metadata of a row no aggregate declares (a fold's, a workflow
 *  instance's), in column order: the owning tenant alone (D-TENANCY-FLAT). */
export const STREAM_TENANT_METADATA = metadataIn(RUNTIME_ROW_TENANT);

/** The tenant metadata every stored event of the tenant-scoped stream of `agg`
 *  carries, under the aggregate's own field name: the tenancy read restriction
 *  lowers over the log unchanged. */
export function streamTenantMetadata(
  agg: Pick<AggregateIR, "name" | "fields" | "capabilities">,
): readonly StreamTenantMetadataField[] {
  return metadataIn(tenantFieldName(agg));
}

/** The tenant metadata of `ctx`'s event log, whose rows several streams share:
 *  that of its tenant-scoped streams, which agree on the field. */
export function eventLogTenantMetadata(
  ctx: Pick<BoundedContextIR, "aggregates">,
): readonly StreamTenantMetadataField[] {
  const stream = ctx.aggregates.find(isTenantScopedStream);
  return stream ? streamTenantMetadata(stream) : STREAM_TENANT_METADATA;
}

/** The stream-tenancy fact of one event-sourced `tenantOwned` aggregate. */
export interface StreamTenancy {
  aggregate: string;
  /** The metadata the stream's events carry. */
  metadata: readonly StreamTenantMetadataField[];
  /** The assignments that stamp a NEW stream's metadata from the principal —
   *  the capability's `onCreate` stamp, nothing else. */
  stamp: readonly ContextStampAssignmentIR[];
  /** The restrictions every stream read applies at the store, over the
   *  metadata column: the `tenancy` restrictions of the aggregate's read scope
   *  (the tenant floor), with the read's `ignoring` clause applied. */
  restrictions: readonly ReadRestriction[];
}

/** True when `agg` is event-sourced and `tenantOwned` — its stream carries
 *  tenant metadata. */
export function isTenantScopedStream(agg: Pick<AggregateIR, "persistedAs" | "capabilities">) {
  return agg.persistedAs === "eventLog" && hasTenantOwned(agg);
}

/** True when `a` is the `tenantOwned` capability's own stamp assignment
 *  (the tenant field) on a `tenantOwned` aggregate — the
 *  tenancy stamp, as opposed to a lifecycle stamp such as `createdAt`. */
export function isTenancyStampAssignment(
  agg: Pick<AggregateIR, "fields" | "capabilities">,
  a: Pick<ContextStampAssignmentIR, "field">,
): boolean {
  return hasTenantOwned(agg) && a.field === tenantField(agg)?.name;
}

/** The stream-tenancy fact of `agg` (resolved within its context's aggregate
 *  `pool`), or undefined when its stream carries no tenant.  Its restrictions
 *  are the tenant half of the read scope: with `split` the caller's reach is no
 *  part of it, since that reads the row's state, which the log has no column
 *  for (a live backend applies it after the fold). */
export function streamTenancyFor(
  agg: AggregateIR,
  pool: AggPool,
  opts: ReadScopeOptions = {},
): StreamTenancy | undefined {
  if (!isTenantScopedStream(agg)) return undefined;
  const stamp = (agg.contextStamps ?? [])
    .filter((s) => s.event === "create")
    .flatMap((s) => s.assignments)
    .filter((a) => isTenancyStampAssignment(agg, a));
  const restrictions = readScopeFor(agg, pool, opts).restrictions.filter(
    (r) => r.kind === "tenancy" && r.bypassable,
  );
  return { aggregate: agg.name, metadata: streamTenantMetadata(agg), stamp, restrictions };
}

/** True when the context's `<ctx>_events` log carries tenant metadata
 *  columns: some aggregate of the context has a tenant-scoped stream.  Rows of
 *  the log's other streams (a `crossTenant` aggregate, an `eventSourced`
 *  workflow) leave them null. */
export function eventLogCarriesTenant(ctx: Pick<BoundedContextIR, "aggregates">): boolean {
  return ctx.aggregates.some(isTenantScopedStream);
}

/** True when some aggregate of the context may dispatch its events inside an
 *  event-origin frame of its own — a tenant-scoped stream's, or a tenantOwned
 *  row's (`eventsCarryRowTenant`) — so a delivery deferred past the commit must
 *  run in a copy of the RAISING frame to keep the event's origin. */
export function eventsKeepOriginFrame(ctx: Pick<BoundedContextIR, "aggregates">): boolean {
  return ctx.aggregates.some((a) => isTenantScopedStream(a) || eventsCarryRowTenant(a));
}

/** The tenant metadata an event carries when it is stored or published, or
 *  undefined when it carries none.  An event carries its stream's tenant when
 *  some tenant-scoped stream of its context folds it (an applier names it):
 *  the stored-event row and the CloudEvents channel envelope then expose the
 *  emitting stream's tenant, so a folded projection or a cross-deployable
 *  consumer reads it from the metadata, never from the payload. */
export function eventTenantMetadataFor(
  ctx: Pick<BoundedContextIR, "aggregates">,
  event: Pick<EventIR, "name">,
): readonly StreamTenantMetadataField[] | undefined {
  const stream = ctx.aggregates.find(
    (a) => isTenantScopedStream(a) && (a.appliers ?? []).some((ap) => ap.event === event.name),
  );
  return stream && streamTenantMetadata(stream);
}
