// The visibility taint's phase-⑦ arm (`src/ir/enrich/mask-taint.ts`): the
// `mask unless` sinks no gate can be inherited for, refused rather than left as
// a silent leak.
//
//   - loom.field-mask-event-channel — a masked value emitted on an event a
//     channel publishes reaches every subscriber in the clear;
//   - loom.field-mask-event-broker — an event that declares its own
//     `mask unless` field, carried by a channel a deployable binds to a broker:
//     the message is published in the clear and the receiving deployable
//     applies its own rules.  In-process delivery inside one deployable is
//     unaffected.  `exposed` on the field accepts it;
//   - loom.provenanced-mask-leak — a `provenanced` field written from a
//     masked value, whose own mask does not hide it from the same callers: the
//     recorded value and lineage inputs would answer the masked value.
//   - loom.field-exposed (warning) / loom.field-exposed-without-mask — the
//     opt-out warns on every build, and is refused where there is no mask;
//   - loom.mask-flow — a value computed from a masked field reaches an exit
//     that neither redacts it nor holds the caller to the mask
//     (`src/ir/plan/mask-answers.ts`);
//   - loom.field-mask-unique-oracle — a `unique` key over a masked field makes
//     an ungated create answer 409 for a value that exists, an existence
//     oracle on the hidden value.  A create gated by the mask predicate itself
//     is not an oracle (the caller who cannot read it is refused first).

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  carriesFieldMask,
  conjoins,
  maskLaunderingEvents,
  provenanceMaskLeaks,
} from "../../enrich/mask-taint.js";
import { brokerChannelBindings } from "../../plan/channel-bindings.js";
import { maskedAnswers } from "../../plan/mask-answers.js";
import { projectionRowMasks } from "../../plan/mask-points.js";
import type { BoundedContextIR, FieldIR, SystemIR } from "../../types/loom-ir.js";
import { isQueryTimeProjection } from "../../types/projection.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { lifecycleGates } from "../../util/op-gates.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { firstNonGateRef, GATE_ALLOWED_REFS } from "./query-checks.js";

export function validateMaskSinks(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  if (!ctx.aggregates.some(carriesFieldMask)) return;
  for (const leak of maskedAnswers(ctx)) {
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message:
        leak.exit === "result"
          ? diagMessage("loom.mask-flow#result", { unit: leak.unit, via: leak.via })
          : diagMessage("loom.mask-flow#echoed", { unit: leak.unit, via: leak.via }),
      source: `${ctx.name}/${leak.unit}`,
    });
  }
  for (const agg of ctx.aggregates) {
    for (const leak of provenanceMaskLeaks(agg, ctx.aggregates)) {
      diags.push({
        severity: "error",
        code: "loom.provenanced-mask-leak",
        message: diagMessage("loom.provenanced-mask-leak", {
          target: leak.target,
          via: leak.via,
          action: leak.action,
        }),
        source: `${ctx.name}/${leak.target}`,
        origin: agg.origin,
      });
    }
  }
  const laundering = maskLaunderingEvents(ctx);
  for (const ch of ctx.channels ?? []) {
    for (const event of ch.carries) {
      const via = laundering.get(event);
      if (via === undefined) continue;
      diags.push({
        severity: "error",
        code: "loom.field-mask-event-channel",
        message: diagMessage("loom.field-mask-event-channel", {
          event,
          channel: ch.name,
          field: via,
        }),
        source: `${ctx.name}/channel/${ch.name}`,
      });
    }
  }
  for (const agg of ctx.aggregates) {
    const masked = new Map(agg.fields.filter((f) => f.maskUnless).map((f) => [f.name, f] as const));
    if (masked.size === 0) continue;
    const createGates = lifecycleGates(canonicalCreate(agg));
    const reported = new Set<string>();
    for (const uk of agg.uniqueKeys ?? []) {
      for (const col of uk.columns) {
        const f = masked.get(col);
        if (!f || reported.has(col) || createGates.some((g) => conjoins(g.expr, f.maskUnless!)))
          continue;
        reported.add(col);
        diags.push({
          severity: "error",
          code: "loom.field-mask-unique-oracle",
          message: diagMessage("loom.field-mask-unique-oracle", { name: agg.name, field: col }),
          source: `${ctx.name}/${agg.name}.${col}`,
          origin: f.origin,
        });
      }
    }
  }
}

/** Every `exposed` field: a warning, or an error when it has no mask to waive. */
export function validateExposedFields(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const owners: { name: string; fields: readonly FieldIR[] }[] = [
    ...ctx.aggregates,
    ...ctx.aggregates.flatMap((a) => a.parts ?? []),
    ...ctx.events,
    ...ctx.valueObjects,
    ...ctx.payloads,
  ];
  for (const owner of owners) {
    for (const f of owner.fields) {
      if (!f.exposed) continue;
      const at = { source: `${ctx.name}/${owner.name}.${f.name}`, origin: f.origin };
      if (f.maskUnless) {
        diags.push({
          severity: "warning",
          code: "loom.field-exposed",
          message: diagMessage("loom.field-exposed", { name: owner.name, field: f.name }),
          ...at,
        });
      } else {
        diags.push({
          severity: "error",
          code: "loom.field-exposed-without-mask",
          message: diagMessage("loom.field-exposed-without-mask", {
            name: owner.name,
            field: f.name,
          }),
          ...at,
        });
      }
    }
  }
}

/** `mask unless` on a projection or workflow state field.  A folded
 *  projection's rows redact at their wire (`projectionRowMasks`), so the mask
 *  is honoured there and held to the aggregate mask's rules; everywhere else
 *  no read applies it, so it is refused rather than dropped. */
export function validateStateMasks(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const wf of ctx.workflows) {
    for (const f of wf.stateFields ?? []) {
      if (!f.maskUnless) continue;
      diags.push({
        severity: "error",
        code: "loom.workflow-state-mask",
        message: diagMessage("loom.workflow-state-mask", { workflow: wf.name, field: f.name }),
        source: `${ctx.name}/${wf.name}.${f.name}`,
        origin: f.origin,
      });
    }
  }
  for (const proj of ctx.projections) {
    for (const f of proj.stateFields) {
      if (!f.maskUnless) continue;
      const source = `${ctx.name}/projection/${proj.name}.${f.name}`;
      const offending = firstNonGateRef(f.maskUnless, GATE_ALLOWED_REFS);
      if (offending !== null) {
        diags.push({
          severity: "error",
          code: "loom.field-mask-not-current-user",
          message: diagMessage("loom.field-mask-not-current-user", {
            name: proj.name,
            fName: f.name,
            offending,
          }),
          source,
          origin: f.origin,
        });
      }
      if (isQueryTimeProjection(proj)) {
        diags.push({
          severity: "error",
          code: "loom.projection-mask-invalid",
          message: diagMessage("loom.projection-mask-invalid#query", {
            name: proj.name,
            field: f.name,
          }),
          source,
          origin: f.origin,
        });
      } else if (f.name === proj.correlationField) {
        diags.push({
          severity: "error",
          code: "loom.projection-mask-invalid",
          message: diagMessage("loom.projection-mask-invalid#key", {
            name: proj.name,
            field: f.name,
          }),
          source,
          origin: f.origin,
        });
      }
    }
    // A query-time projection over a masked fold reads the stored rows
    // directly, past the wire that redacts them.
    const src = proj.query?.sourceKind === "projection" ? proj.query.source : undefined;
    const folded = ctx.projections.find((x) => x.name === src);
    if (folded && projectionRowMasks(folded).length > 0) {
      diags.push({
        severity: "error",
        code: "loom.projection-mask-invalid",
        message: diagMessage("loom.projection-mask-invalid#source", {
          name: proj.name,
          src: folded.name,
        }),
        source: `${ctx.name}/projection/${proj.name}`,
        origin: proj.origin,
      });
    }
  }
}

/** Refuse each broker-bound channel that carries an event declaring its own
 *  `mask unless` field without `exposed` (once per channel, event and field). */
export function validateBrokerEventMasks(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const contexts = new Map(sys.subdomains.flatMap((sd) => sd.contexts).map((c) => [c.name, c]));
  const seen = new Set<string>();
  for (const d of sys.deployables) {
    for (const b of brokerChannelBindings(d, sys)) {
      const ctx = contexts.get(b.contextName);
      for (const name of b.events) {
        const ev = ctx?.events.find((e) => e.name === name);
        for (const f of ev?.fields ?? []) {
          if (!f.maskUnless || f.exposed) continue;
          const key = `${b.contextName}/${b.channelName}/${name}/${f.name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          diags.push({
            severity: "error",
            code: "loom.field-mask-event-broker",
            message: diagMessage("loom.field-mask-event-broker", {
              event: name,
              field: f.name,
              channel: b.channelName,
              storage: b.storageName,
            }),
            source: `${b.contextName}/channel/${b.channelName}`,
            origin: f.origin,
          });
        }
      }
    }
  }
}
