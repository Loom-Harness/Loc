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
//     The same exits, and a served `derived` or a read's predicate computed
//     from one (`src/ir/plan/mask-filters.ts`), are refused for a `secret`
//     field, which nobody may read;
//     So is a predicate that picks a caller's rows by one: a capability filter
//     or a policy rule (`src/ir/plan/row-predicate-masks.ts`);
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
import { instanceRecordName } from "../../../util/instance-record.js";
import { conjoins } from "../../enrich/mask-gates.js";
import { maskedAnswers, servedSecretDerived } from "../../plan/mask-answers.js";
import { secretFilters } from "../../plan/mask-filters.js";
import { maskedRefusals } from "../../plan/mask-refusals.js";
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
import { maskedRowPredicates } from "../../plan/row-predicate-masks.js";
import type {
  BoundedContextIR,
  ExprIR,
  FieldIR,
  LoomModel,
  ProjectionIR,
  SystemIR,
} from "../../types/loom-ir.js";
import { loweredUniqueKey } from "../../types/lowered.js";
import { isQueryTimeProjection } from "../../types/projection.js";
import { eachContextBody, entryName } from "../../util/bodies.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { fieldMask } from "../../util/mask-of.js";
import { lifecycleGates } from "../../util/op-gates.js";
import { typeLabel } from "../../util/type-label.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep, walkWorkflowStmtsDeep } from "../../util/walk.js";
import { isNeverRead } from "../../util/wire-access.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { firstNonGateRef, GATE_ALLOWED_REFS } from "./query-checks.js";

function storeRefused(leak: MaskedStore, source: string): LoomDiagnostic {
  const { unit, via, target } = leak;
  if (leak.secret) {
    return {
      severity: "error",
      code: "loom.mask-flow",
      message: diagMessage("loom.mask-flow#secret-written", { unit, via, target }),
      source,
    };
  }
  return {
    severity: "error",
    code: "loom.mask-flow",
    message: leak.carriable
      ? diagMessage("loom.mask-flow#stored", { unit, via, target })
      : diagMessage("loom.mask-flow#sent", { unit, via, target }),
    source,
  };
}

/** Whether a declaration of `ctx` hides a field from some reader. */
const hidesAField = (ctx: BoundedContextIR): boolean =>
  [
    ...ctx.valueObjects,
    ...ctx.aggregates.flatMap((a) => [a, ...a.parts]),
    ...ctx.events,
    ...ctx.projections.map((p) => ({ fields: p.stateFields })),
    ...ctx.workflows.map((w) => ({ fields: w.stateFields ?? [] })),
  ].some((h) => h.fields.some((f) => fieldMask(f) || f.access === "secret"));

/** A `migration` block that copies a masked value where its mask is lost. */
export function validateMigrationMasks(loom: LoomModel, diags: LoomDiagnostic[]): void {
  const copies = migrationCopies(loom);
  for (const leak of copies.stores) diags.push(storeRefused(leak, leak.unit));
  reportExposures(copies.exposures, diags);
}

export function validateMaskSinks(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  const contexts = contextsOf(sys, ctx);
  for (const { unit, via, target, hidden } of unservedLineageInputs(ctx, contexts)) {
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message:
        hidden === "never"
          ? diagMessage("loom.mask-flow#lineage", { unit, via, target })
          : diagMessage("loom.mask-flow#lineage-masked", { unit, via, target }),
      source: `${ctx.name}/${unit}`,
    });
  }
  // A body holds rows and events of the other contexts as well.
  if (!contexts.some(hidesAField)) return;
  for (const { unit, via, exit, secret } of maskedAnswers(ctx, contexts)) {
    const source = `${ctx.name}/${unit}`;
    if (secret) {
      diags.push({
        severity: "error",
        code: "loom.mask-flow",
        message:
          exit === "result"
            ? diagMessage("loom.mask-flow#secret-result", { unit, via })
            : diagMessage("loom.mask-flow#secret-echoed", { unit, via }),
        source,
      });
      continue;
    }
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message:
        exit === "result"
          ? diagMessage("loom.mask-flow#result", { unit, via })
          : diagMessage("loom.mask-flow#echoed", { unit, via }),
      source,
    });
  }
  for (const { owner, derived, via } of servedSecretDerived(ctx, contexts)) {
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message: diagMessage("loom.mask-flow#secret-derived", { owner, derived, via }),
      source: `${ctx.name}/${owner}.${derived}`,
    });
  }
  for (const leak of maskedStores(ctx, contexts))
    diags.push(storeRefused(leak, `${ctx.name}/${leak.unit}`));
  for (const leak of maskedStateLoggedInClear(ctx, contexts).leaks) {
    const { owner, field, event, eventField } = leak;
    const source = `${ctx.name}/${owner}`;
    if (leak.projection) {
      const hidden = leak.secret ? "secret" : "mask unless";
      diags.push({
        severity: "error",
        code: "loom.mask-flow",
        message: diagMessage("loom.mask-flow#logged-projection", {
          field,
          event,
          eventField,
          projection: owner,
          hidden,
        }),
        source,
      });
      continue;
    }
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message: leak.secret
        ? diagMessage("loom.mask-flow#secret-logged", {
            field,
            event,
            eventField,
            aggregate: owner,
          })
        : diagMessage("loom.mask-flow#logged", { field, event, eventField, aggregate: owner }),
      source,
    });
  }
  for (const agg of ctx.aggregates) {
    const masked = new Map(agg.fields.filter(fieldMask).map((f) => [f.name, f] as const));
    if (masked.size === 0) continue;
    const createGates = lifecycleGates(canonicalCreate(agg));
    const reported = new Set<string>();
    for (const uk of agg.uniqueKeys ?? []) {
      for (const col of loweredUniqueKey(uk).columns) {
        const f = masked.get(col);
        const mask = f && fieldMask(f);
        if (!f || !mask || reported.has(col) || createGates.some((g) => conjoins(g.expr, mask)))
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

/** A read whose predicate or order depends on a `secret`, or on a stored event
 *  with a field some reader may not see. */
export function validateSecretFilters(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  for (const { unit, via, by } of secretFilters(ctx, contextsOf(sys, ctx)).filters) {
    const source = `${ctx.name}/${unit}`;
    if (by === "storedEvent") {
      diags.push({
        severity: "error",
        code: "loom.mask-flow",
        message: diagMessage("loom.mask-flow#stored-event", { unit, via }),
        source,
      });
      continue;
    }
    if (by === "order") {
      diags.push({
        severity: "error",
        code: "loom.mask-flow",
        message: diagMessage("loom.mask-flow#secret-order", { unit, via }),
        source,
      });
      continue;
    }
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message:
        by === "key"
          ? diagMessage("loom.mask-flow#secret-key", { unit, via })
          : diagMessage("loom.mask-flow#secret-filter", { unit, via }),
      source,
    });
  }
}

/** A refusal a masked value decides, which tells it to whoever tries. */
export function validateMaskedRefusals(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  for (const { unit, via, rule, secretKey } of maskedRefusals(ctx, contextsOf(sys, ctx)).found) {
    const source = `${ctx.name}/${unit}`;
    if (secretKey) {
      diags.push({
        severity: "error",
        code: "loom.mask-flow",
        message: diagMessage("loom.mask-flow#secret-get", { unit, via }),
        source,
      });
      continue;
    }
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message:
        rule === undefined
          ? diagMessage("loom.mask-flow#refused", { unit, via })
          : diagMessage("loom.mask-flow#rule-refuses", { unit, via, rule }),
      source,
    });
  }
}

/** A filter or a policy rule that picks a caller's rows by a masked field, and
 *  a mask on a field the compiler picks them by. */
export function validateMaskedRowPredicates(
  ctx: BoundedContextIR,
  sys: SystemIR | undefined,
  diags: LoomDiagnostic[],
): void {
  for (const p of maskedRowPredicates(ctx, contextsOf(sys, ctx), sys).found) {
    const { rule, aggregate } = p;
    const vias = p.vias.join("', '");
    const masked = ctx.aggregates
      .find((a) => a.name === aggregate)
      ?.fields.find((f) => p.vias.includes(`${aggregate}.${f.name}`));
    diags.push({
      severity: "error",
      code: "loom.mask-flow",
      message: p.generated
        ? diagMessage("loom.mask-flow#row-rule-generated", { rule, aggregate, vias })
        : diagMessage("loom.mask-flow#row-rule", { rule, aggregate, vias }),
      source: `${ctx.name}/${aggregate}`,
      ...(p.generated && masked?.origin ? { origin: masked.origin } : {}),
    });
  }
}

/** A query-time projection whose rows carry a hidden value nothing redacts. */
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
      const at = { source: `${ctx.name}/projection/${proj.name}`, origin: proj.origin };
      if (r.secret) {
        diags.push({
          severity: "error",
          code: "loom.mask-flow",
          message: diagMessage("loom.mask-flow#secret-projected", { name, src, vias }),
          ...at,
        });
        continue;
      }
      diags.push({
        severity: "error",
        code: "loom.mask-flow",
        message: diagMessage("loom.mask-flow#projected", { name, src, vias }),
        ...at,
      });
    }
  }
}

/** A body that takes a field a mask may null off a projection's row must see
 *  it as optional. */
export function validateMaskedRowReads(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const masked = new Map(
    ctx.projections.flatMap((p) => (p.query?.rowMasks ? [[p.name, p] as const] : [])),
  );
  if (masked.size === 0) return;
  /** The rows each entry point binds, by its declaration: its answer names
   *  them too. */
  const bound = new Map<unknown, Map<string, ProjectionIR>>();
  const told = new Set<string>();
  eachContextBody(ctx, {}, (b) => {
    const rows = bound.get(b.decl) ?? new Map<string, ProjectionIR>();
    bound.set(b.decl, rows);
    const visit = (e: ExprIR): void => {
      if (e.kind !== "member" || e.receiver.kind !== "ref") return;
      const p = rows.get(e.receiver.name);
      if (!p?.query?.rowMasks?.some((m) => m.field === e.member)) return;
      const field = p.stateFields.find((f) => f.name === e.member);
      if (!field || field.optional || field.type.kind === "optional") return;
      const at = `${b.source} ${p.name}.${field.name}`;
      if (told.has(at)) return;
      told.add(at);
      diags.push({
        severity: "error",
        code: "loom.projection-select-optional",
        message: diagMessage("loom.projection-select-optional#masked", {
          reader: entryName(b),
          name: p.name,
          field: field.name,
          type: typeLabel(field.type),
        }),
        source: b.source,
        origin: p.origin,
      });
    };
    if (b.form === "expr") walkExprDeep(b.expr, visit);
    if (b.form !== "workflow") return;
    for (const st of b.stmts)
      walkWorkflowStmtsDeep(st, (n) => {
        const p = n.kind === "projection-let" ? masked.get(n.projectionName) : undefined;
        if (n.kind === "projection-let" && p) rows.set(n.name, p);
      });
    for (const st of b.stmts) walkWorkflowStmtExprsDeep(st, visit);
  });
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
    if (e.rows.length > 0) {
      diags.push({
        severity: "warning",
        code: "loom.mask-exposed",
        message: diagMessage("loom.mask-exposed#rows", { rows: e.rows.join("', '") }),
        ...at,
      });
    }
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
    } else if (e.rows.length === 0) {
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
      if (!fieldMask(f)) continue;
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
      const mask = fieldMask(f);
      if (!mask) continue;
      const source = `${ctx.name}/projection/${proj.name}.${f.name}`;
      const offending = firstNonGateRef(mask, GATE_ALLOWED_REFS);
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

/** Where a field cannot be `internal` or `secret`: a read has to answer it, or
 *  nothing would ever read it. */
export function validateHiddenRowFields(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const hidden = (fields: readonly FieldIR[] | undefined) => (fields ?? []).filter(isNeverRead);
  const readBy = [
    ...ctx.workflows.map((w) => ({
      row: w.name,
      at: w.name,
      key: w.correlationField,
      fields: w.stateFields,
    })),
    ...ctx.projections.map((p) => ({
      row: p.name,
      at: `projection/${p.name}`,
      key: p.correlationField,
      fields: p.stateFields,
    })),
  ];
  for (const { row, at, key, fields } of readBy) {
    for (const f of hidden(fields).filter((x) => x.name === key)) {
      diags.push({
        severity: "error",
        code: "loom.mask-row-field",
        message: diagMessage("loom.mask-row-field#key", { row, field: f.name }),
        source: `${ctx.name}/${at}.${f.name}`,
        origin: f.origin,
      });
    }
  }
  for (const proj of ctx.projections.filter(isQueryTimeProjection)) {
    for (const f of hidden(proj.stateFields)) {
      diags.push({
        severity: "error",
        code: "loom.mask-row-field",
        message: diagMessage("loom.mask-row-field#query", { row: proj.name, field: f.name }),
        source: `${ctx.name}/projection/${proj.name}.${f.name}`,
        origin: f.origin,
      });
    }
  }
  for (const p of ctx.payloads.filter((x) => x.kind !== "event")) {
    for (const f of hidden(p.fields)) {
      diags.push({
        severity: "error",
        code: "loom.mask-row-field",
        message: diagMessage("loom.mask-row-field#record", {
          kind: p.kind,
          record: p.name,
          field: f.name,
          access: f.access,
        }),
        source: `${ctx.name}/${p.name}.${f.name}`,
        origin: f.origin,
      });
    }
  }
  // An instance is answered as the record of this name, which sends what it names.
  for (const wf of ctx.workflows) {
    const record = ctx.payloads.find((p) => p.name === instanceRecordName(wf.name));
    const kept = new Set(hidden(wf.stateFields).map((f) => f.name));
    // The key is refused where it is declared.
    if (wf.correlationField) kept.delete(wf.correlationField);
    for (const f of record?.fields.filter((x) => kept.has(x.name)) ?? []) {
      diags.push({
        severity: "error",
        code: "loom.mask-row-field",
        message: diagMessage("loom.mask-row-field#instance", {
          record: record!.name,
          row: wf.name,
          field: f.name,
        }),
        source: `${ctx.name}/${record!.name}.${f.name}`,
        origin: f.origin,
      });
    }
  }
}

/** Refuse each broker-bound channel that carries a hidden event field, unless
 *  every `emit` of the event accepts it with `exposed(…)`. */
export function validateBrokerEventMasks(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const m of brokerMasks(sys)) {
    if (brokerAccepted(m)) continue;
    const { event, channel, storage } = m;
    const field = m.field.name;
    const hidden = m.field.access === "secret" ? "`secret`" : "`mask unless`";
    diags.push({
      severity: "error",
      code: "loom.field-mask-event-broker",
      message:
        m.writes.length > 0
          ? diagMessage("loom.field-mask-event-broker", { event, field, hidden, channel, storage })
          : diagMessage("loom.field-mask-event-broker#not-emitted", {
              event,
              field,
              hidden,
              channel,
              storage,
            }),
      source: `${m.context}/channel/${m.channel}`,
      origin: m.field.origin,
    });
  }
}
