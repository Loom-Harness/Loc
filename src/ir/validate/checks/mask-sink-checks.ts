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
import { carriesFieldMask, conjoins } from "../../enrich/mask-taint.js";
import { maskedAnswers } from "../../plan/mask-answers.js";
import { projectionRowMasks } from "../../plan/mask-points.js";
import {
  brokerAccepted,
  brokerMasks,
  exposures,
  maskedStateLoggedInClear,
  maskedStores,
} from "../../plan/mask-stores.js";
import type { BoundedContextIR, SystemIR } from "../../types/loom-ir.js";
import { isQueryTimeProjection } from "../../types/projection.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { lifecycleGates } from "../../util/op-gates.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { firstNonGateRef, GATE_ALLOWED_REFS } from "./query-checks.js";

export function validateMaskSinks(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const masksEvents = ctx.events.some((e) => e.fields.some((f) => f.maskUnless));
  if (!masksEvents && !ctx.aggregates.some(carriesFieldMask)) return;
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
  for (const leak of maskedStores(ctx)) {
    const { unit, via, target } = leak;
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message: leak.carriable
        ? diagMessage("loom.mask-flow#stored", { unit, via, target })
        : diagMessage("loom.mask-flow#sent", { unit, via, target }),
      source: `${ctx.name}/${leak.unit}`,
    });
  }
  for (const leak of maskedStateLoggedInClear(ctx).leaks) {
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message: diagMessage("loom.mask-flow#logged", {
        aggregate: leak.aggregate,
        field: leak.field,
        event: leak.event,
        eventField: leak.eventField,
      }),
      source: `${ctx.name}/${leak.aggregate}`,
    });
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

/** Every `exposed(…)`: a warning naming what it accepts, or an error when
 *  there is nothing to accept. */
export function validateExposures(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  for (const e of exposures(ctx, sys)) {
    const at = { source: e.source, ...(e.origin ? { origin: e.origin } : {}) };
    if (e.waives.length > 0 || e.asked) {
      diags.push({
        severity: "warning",
        code: "loom.mask-exposed",
        message:
          e.waives.length > 0
            ? diagMessage("loom.mask-exposed#masked", { vias: e.waives.join("', '") })
            : diagMessage("loom.mask-exposed#asked"),
        ...at,
      });
    } else {
      diags.push({
        severity: "error",
        code: "loom.mask-exposed-nothing",
        message: diagMessage("loom.mask-exposed-nothing"),
        ...at,
      });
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

/** Refuse each broker-bound channel that carries a masked event field, unless
 *  every `emit` of the event accepts it with `exposed(…)`. */
export function validateBrokerEventMasks(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const m of brokerMasks(sys)) {
    if (brokerAccepted(m)) continue;
    const { event, channel, storage } = m;
    const field = m.field.name;
    diags.push({
      severity: "error",
      code: "loom.field-mask-event-broker",
      message:
        m.writes.length > 0
          ? diagMessage("loom.field-mask-event-broker", { event, field, channel, storage })
          : diagMessage("loom.field-mask-event-broker#not-emitted", {
              event,
              field,
              channel,
              storage,
            }),
      source: `${m.context}/channel/${m.channel}`,
      origin: m.field.origin,
    });
  }
}
