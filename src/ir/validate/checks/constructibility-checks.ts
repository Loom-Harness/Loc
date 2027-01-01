import { diagMessage } from "../../../diagnostics/messages.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { forCreateInput, isConstructible } from "../../enrich/wire-projection.js";
import {
  createBodyEffect,
  eventLogCreateEffects,
  workflowCreateEffects,
} from "../../plan/create-body.js";
import { firstValueGap, startDefault } from "../../plan/first-value.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../types/loom-ir.js";
import { loweredAggregate } from "../../types/lowered.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { stampedFields } from "../../util/stamped-fields.js";
import { tenantField } from "../../util/tenant-field.js";
import { hasTenantOwned } from "../../util/tenant-stance.js";
import { aggregateIsVersioned } from "../../util/versioned-capability.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// Server-initialised-field constructibility (F-017).
//
// `protected` / `internal` take a field OFF the create input — the server owns
// its value.  But "the server owns it" is only half a contract: something has
// to WRITE it.  A field that is
//
//   * non-optional (so `null` is not a legal value for it),
//   * off the create input (so the client cannot supply it),
//   * carries no `= <default>` (so construction has no declared value), and
//   * is written by no lifecycle `stamp` (so persist-time supplies none),
//
// has NO input, anywhere, that gives it a value.  The aggregate cannot be
// created — which is not a per-backend detail but a property of the MODEL, and
// exactly why this is a validate-time refusal rather than an emitter seed:
//
//   aggregate Thing has crud { label: string  protected total: money }
//
// | backend | what the synthesized create does with `total` |
// |---|---|
// | node    | `total: null` into a non-nullable `Decimal` slot — TS2322, the emitted project does not compile; reached at runtime it was `HTTP 500` / "Cannot read properties of null (reading 'toString')" |
// | dotnet  | never assigns it — `default!`, so a fabricated `0` is persisted silently |
// | java    | never assigns it — `null` into a `NOT NULL` column, the insert fails at flush |
// | elixir  | never casts it — `nil` against `null: false`, the insert raises |
// | python  | `None` into a `NOT NULL` column |
//
// A value seeded by the emitters compiles, but the VALUE is fabricated, and a
// silently-wrong `0` or "now" is worse than a refusal.  So the rule is the same
// for every type, a counter and a flag included: the model says the first value, in one of the three ways that make it constructible
// (`= <default>`, the `create` body, or `T?`).
//
// What is deliberately NOT flagged:
//
//   * a COLLECTION  — absent is the empty collection.  `protected party:
//                     Pokemon id[]` built up by later operations is ordinary
//                     modelling, and every backend already lands `[]` there.
//   * `stamped`     — its rule sets it, and one without an `onCreate` rule is
//                     `loom.stamped-without-stamp`; the advice here (a default,
//                     the `create` body) is not open to it.
//   * the built-in tokens — `id` and the `rowVersion` counter are kept by the
//                     generated code.  A token the author declares has no such
//                     writer, so it is judged like any other field.
//   * abstract      — never instantiated.
//   * non-constructible — no create factory is emitted at all
//                     (`isConstructible`), so there is no site to leave unset.
//
// The capability prelude is the false-positive hazard this check is shaped
// around: `timestamped` / `attributed` (createdAt/updatedAt/createdBy/updatedBy), `tenantOwned`
// (tenantId), `versioned` (version) and `softDeletable` (isDeleted, deletedAt) all
// put server-owned fields on an aggregate — and each of them STAMPS the field, gives it a
// default or declares it optional, which is exactly what the exemptions below read.
//
// The same rule holds for two records with no create input at all, where it covers
// every field: an event-sourced aggregate, whose fields the `apply` of an event
// assigns (`validateEventLogStarts`), and the state of a workflow, which its starting
// `create` assigns (`validateWorkflowStarts`).  `firstValueGap`
// (`src/ir/plan/first-value.ts`) judges all three.
// ---------------------------------------------------------------------------

/** Fields that are server-owned but that nothing writes — see the module
 *  header.  One diagnostic per offending field. */
export function validateServerInitialisedFields(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  for (const agg of ctx.aggregates as EnrichedAggregateIR[]) {
    if (agg.isAbstract) continue;
    // Loom writes the rows of a built-in aggregate.
    if (agg.builtin) continue;
    // Judged by `validateEventLogStarts`.
    if (agg.persistedAs === "eventLog") continue;
    if (!isConstructible(agg)) continue;
    const suppliable = new Set(forCreateInput(agg.fields).map((f) => f.name));
    const stamped = stampedFields(agg);
    const body = createBodyEffect(
      agg,
      agg.fields.map((f) => f.name),
    );
    for (const f of agg.fields) {
      if (suppliable.has(f.name)) continue;
      if (f.access === "stamped" || stamped.has(f.name)) continue;
      if (f.name === ROW_VERSION_FIELD && aggregateIsVersioned(agg)) continue;
      const gap = firstValueGap(f, body, f.default);
      if (!gap) continue;
      diags.push({
        severity: "error",
        ...(gap === "read-early"
          ? {
              code: "loom.create-param-required-omitted",
              message: diagMessage("loom.create-param-required-omitted#read-early", {
                agg: agg.name,
                field: f.name,
              }),
            }
          : {
              code: "loom.unconstructible-server-field",
              message: diagMessage("loom.unconstructible-server-field", {
                agg: agg.name,
                field: f.name,
                access: f.access ?? "protected",
                hasCreate: canonicalCreate(agg) !== null,
              }),
            }),
        source: `${ctx.name}/${agg.name}.${f.name}`,
        origin: f.origin,
      });
    }
  }
}

/** Fields of an event-sourced aggregate that a `create` leaves without a first value.
 *  The stream's own metadata holds the tenant, and a stamped field is refused with the
 *  capability that brings it (`loom.capability-event-sourced`). */
export function validateEventLogStarts(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const agg of ctx.aggregates) {
    if (agg.persistedAs !== "eventLog" || agg.isAbstract) continue;
    const stamped = new Set(
      loweredAggregate(agg).contextStamps.flatMap((s) => s.assignments.map((a) => a.field)),
    );
    const tenant = hasTenantOwned(agg) ? tenantField(agg) : undefined;
    const fields = agg.fields.filter((f) => !stamped.has(f.name) && f !== tenant);
    const effects = eventLogCreateEffects(
      agg,
      fields.map((f) => f.name),
    );
    for (const field of fields) {
      for (const { create, effect } of effects) {
        const gap = firstValueGap(field, effect, startDefault(field, "stream", ctx));
        if (!gap) continue;
        diags.push({
          severity: "error",
          code: "loom.applier-field-no-start",
          message:
            gap === "read-early"
              ? diagMessage("loom.applier-field-no-start#read-early", {
                  name: agg.name,
                  field: field.name,
                  create: createLabel(create.name),
                })
              : diagMessage("loom.applier-field-no-start", {
                  name: agg.name,
                  field: field.name,
                  create: createLabel(create.name),
                  events: [...effect.raised].join(", "),
                  perLoad: field.default !== undefined,
                  token: field.access === "token",
                }),
          source: `${ctx.name}/${agg.name}`,
          origin: field.origin ?? agg.origin,
        });
      }
    }
  }
}

/** Fields of a workflow's state that a starting `create` leaves without a first value.
 *  The correlation field takes the key the instance is started under. */
export function validateWorkflowStarts(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const wf of ctx.workflows) {
    // Without one the workflow keeps no instance (`loom.workflow-uncorrelated-state-write`).
    if (!wf.correlationField) continue;
    const fields = wf.stateFields.filter((f) => f.name !== wf.correlationField);
    const effects = workflowCreateEffects(
      wf,
      fields.map((f) => f.name),
    );
    for (const field of fields) {
      const start = startDefault(field, wf.eventSourced ? "stream" : "row", ctx);
      for (const { create, effect } of effects) {
        const gap = firstValueGap(field, effect, start);
        if (!gap) continue;
        const starter = create.eventRef
          ? `create(${create.eventBinding}: ${create.eventRef})`
          : createLabel(create.name);
        const from = { source: `${ctx.name}/${wf.name}`, origin: field.origin ?? wf.origin };
        if (gap === "read-early") {
          diags.push({
            severity: "error",
            code: "loom.state-field-no-start",
            message: diagMessage("loom.state-field-no-start#read-early", {
              name: wf.name,
              field: field.name,
              create: starter,
            }),
            ...from,
          });
          continue;
        }
        const perLoad = field.default !== undefined;
        const token = field.access === "token";
        const events = [...effect.raised].join(", ");
        diags.push({
          severity: "error",
          code: "loom.state-field-no-start",
          message: wf.eventSourced
            ? diagMessage("loom.state-field-no-start#stream", {
                name: wf.name,
                field: field.name,
                create: starter,
                events,
                perLoad,
                token,
              })
            : diagMessage("loom.state-field-no-start", {
                name: wf.name,
                field: field.name,
                create: starter,
                perLoad,
                token,
              }),
          ...from,
        });
      }
    }
  }
}

/** A `create` as its author wrote it; the unnamed one is called `create`. */
const createLabel = (name: string | null): string =>
  name && name !== "create" ? `create ${name}` : "create";
