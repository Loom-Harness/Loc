// The mask rules of phase ⑦: what no gate or serializer can apply a
// `mask unless` to, refused rather than left as a silent leak.
//
//   - loom.mask-flow — a value computed from a masked field reaches an answer
//     its caller is not held to (`src/ir/plan/mask-answers.ts`) or a
//     projection's rows (`src/ir/plan/projection-mask-reads.ts`), or is left
//     where somebody else reads it and its mask does not follow
//     (`src/ir/plan/mask-stores.ts`), or a value its
//     readers may not read reaches the lineage a served `provenanced` field
//     answers with, which `exposed(…)` does not accept;
//   - loom.mask-exposed (warning) / loom.mask-exposed-nothing — `exposed(…)`
//     accepts one such exit and warns on every build; it is refused where
//     there is nothing to accept;
//   - loom.field-mask-event-broker — an event with a masked field, carried by a
//     channel a deployable binds to a broker: the message is published in the
//     clear and the receiving deployable applies its own rules.  In-process
//     delivery inside one deployable is unaffected;
//   - loom.field-mask-unique-oracle — a `unique` key over a masked field makes
//     an ungated create answer 409 for a value that exists, an existence
//     oracle on the hidden value.  A create gated by the mask predicate itself
//     is not an oracle (the caller who cannot read it is refused first).

import { diagMessage } from "../../../diagnostics/messages.js";
import { conjoins } from "../../enrich/mask-gates.js";
import { carriesFieldMask } from "../../enrich/mask-members.js";
import { maskedAnswers } from "../../plan/mask-answers.js";
import {
  brokerAccepted,
  brokerMasks,
  contextsOf,
  type Exposure,
  exposures,
  type MaskedStore,
  maskedStateLoggedInClear,
  maskedStores,
  migrationCopies,
  unservedLineageInputs,
} from "../../plan/mask-stores.js";
import { projectionMaskReads } from "../../plan/projection-mask-reads.js";
import type { BoundedContextIR, LoomModel, SystemIR } from "../../types/loom-ir.js";
import { isQueryTimeProjection } from "../../types/projection.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { lifecycleGates } from "../../util/op-gates.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { firstNonGateRef, GATE_ALLOWED_REFS } from "./query-checks.js";

function storeRefused(leak: MaskedStore, source: string): LoomDiagnostic {
  const { unit, via, target } = leak;
  return {
    severity: "error",
    code: "loom.mask-flow",
    message: leak.carriable
      ? diagMessage("loom.mask-flow#stored", { unit, via, target })
      : diagMessage("loom.mask-flow#sent", { unit, via, target }),
    source,
  };
}

/** A `migration` block that copies a masked value where its mask is lost. */
export function validateMigrationMasks(loom: LoomModel, diags: LoomDiagnostic[]): void {
  const copies = migrationCopies(loom);
  for (const leak of copies.stores) diags.push(storeRefused(leak, leak.unit));
  reportExposures(copies.exposures, diags);
}

export function validateMaskSinks(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const { unit, via, target, hidden } of unservedLineageInputs(ctx)) {
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message:
        hidden === "never"
          ? diagMessage("loom.mask-flow#lineage", { unit, via, target })
          : diagMessage("loom.mask-flow#lineage-exposed", { unit, via, target }),
      source: `${ctx.name}/${unit}`,
    });
  }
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
  for (const leak of maskedStores(ctx)) diags.push(storeRefused(leak, `${ctx.name}/${leak.unit}`));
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

/** A query-time projection whose rows carry a masked value nothing redacts. */
export function validateProjectionMaskReads(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  for (const proj of ctx.projections) {
    for (const r of projectionMaskReads(proj, ctx, contextsOf(sys, ctx)).reads) {
      const name = proj.name;
      const src = r.source;
      const vias = r.members.join("', '");
      diags.push({
        severity: "error",
        code: "loom.mask-flow",
        message:
          r.role === "from"
            ? diagMessage("loom.mask-flow#projected", { name, src, vias })
            : diagMessage("loom.mask-flow#joined", { name, src, vias }),
        source: `${ctx.name}/projection/${proj.name}`,
        origin: proj.origin,
      });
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
  reportExposures(exposures(ctx, sys), diags);
}

function reportExposures(found: readonly Exposure[], diags: LoomDiagnostic[]): void {
  for (const e of found) {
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
