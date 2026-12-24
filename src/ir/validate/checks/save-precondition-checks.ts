import { diagMessage } from "../../../diagnostics/messages.js";
import { isStdlibError } from "../../../util/error-defaults.js";
import { savePreconditionTokenFields } from "../../plan/save-preconditions.js";
import type { BoundedContextIR, ExprIR, LoomModel } from "../../types/loom-ir.js";
import { loweredAggregate } from "../../types/lowered.js";
import { aggregateIsEventSourced } from "../../util/resolve-datasource.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// Save-time preconditions (`precondition onUpdate|onDelete <expr> [else
// <Error>]`).
//
//   - `loom.save-precondition-expr-invalid` — the predicate renders into the
//     guarded `UPDATE … WHERE` / `DELETE … WHERE`, so it may read only
//     `persisted.<field>`, the writer's fields (bare or `this.<field>`),
//     literals, enum values and the pure operators.  Anything needing a host
//     runtime (a call, a collection, a principal, a nested member walk) has no
//     SQL form.
//   - `loom.save-precondition-token-ambiguous` — at most one `token` field is
//     read through `persisted` per aggregate: it is the field a write carries
//     as `If-Match` and a read answers as `ETag`, and a request has one.
//   - `loom.save-precondition-unknown-error` — `else <Error>` names a stdlib
//     error or an `error` record in scope.
//   - `loom.save-precondition-error-has-fields` — the guarded write learns
//     only that it matched no row, so nothing can fill an error's fields: the
//     `else` error must declare none.
//   - `loom.save-precondition-event-sourced` — an event-sourced aggregate
//     (`persistedAs: eventLog`) appends events and never updates or deletes a
//     row, so there is no write for the predicate to guard; its stream version
//     is its concurrency control.  The same on every target.  When a capability
//     applied at context scope brought the precondition, the message names it,
//     so the author applies the capability per aggregate instead.
// ---------------------------------------------------------------------------

/** The `ExprIR` kinds that render as a SQL scalar or operator.  `member` and
 *  `ref` are admitted only in the column-reading shapes checked below. */
const SQL_KINDS: ReadonlySet<ExprIR["kind"]> = new Set<ExprIR["kind"]>([
  "literal",
  "ref",
  "member",
  "this",
  "paren",
  "unary",
  "binary",
  "ternary",
  "coalesce",
]);

/** A ref kind that names a column of the written row or a literal. */
const COLUMN_REF_KINDS: ReadonlySet<string> = new Set(["this-prop", "enum-value"]);

/** The first node of `predicate` outside the renderable subset, as the
 *  user-facing description of what it is, or undefined when it renders. */
function unrenderableSavePreconditionPart(predicate: ExprIR): string | undefined {
  // A `persisted` ref / a `this` is admitted only as the receiver of a
  // one-step member read; record the receivers the member reads admit.
  const admittedReceivers = new Set<ExprIR>();
  let offence: string | undefined;
  walkExprDeep(predicate, (e) => {
    if (offence) return;
    if (!SQL_KINDS.has(e.kind)) {
      offence = `a '${e.kind}' expression`;
      return;
    }
    if (e.kind === "member") {
      const r = e.receiver;
      const columnRead = (r.kind === "ref" && r.refKind === "persisted") || r.kind === "this";
      if (columnRead) admittedReceivers.add(r);
      else offence = `the member read '.${e.member}' on something other than 'persisted' or 'this'`;
      return;
    }
    if (e.kind === "this" && !admittedReceivers.has(e)) {
      offence = "a bare 'this'";
      return;
    }
    if (e.kind !== "ref" || admittedReceivers.has(e)) return;
    if (e.refKind === "persisted") offence = "a bare 'persisted' (read one of its fields)";
    else if (!COLUMN_REF_KINDS.has(e.refKind)) offence = `'${e.name}'`;
  });
  return offence;
}

/** The `error` records a save-time precondition can answer in `ctx`, by
 *  name, with how many fields each declares. */
function errorsInScope(ctx: BoundedContextIR, model: LoomModel): ReadonlyMap<string, number> {
  return new Map(
    [...ctx.payloads, ...(model.rootPayloads ?? [])]
      .filter((p) => p.kind === "error")
      .map((p) => [p.name, p.fields.length] as const),
  );
}

export function validateSavePreconditions(
  ctx: BoundedContextIR,
  model: LoomModel,
  diags: LoomDiagnostic[],
): void {
  const errors = errorsInScope(ctx, model);
  for (const agg of ctx.aggregates) {
    const preconditions = loweredAggregate(agg).savePreconditions ?? [];
    if (preconditions.length === 0) continue;
    const source = `${ctx.name}/${agg.name}`;
    if (aggregateIsEventSourced(agg)) {
      const first = preconditions[0]!;
      diags.push({
        severity: "error",
        code: "loom.save-precondition-event-sourced",
        message: diagMessage("loom.save-precondition-event-sourced", {
          aggregate: agg.name,
          event: first.event === "update" ? "onUpdate" : "onDelete",
          capability: first.capabilityOrigin,
        }),
        source,
        origin: first.origin ?? agg.origin,
      });
    }
    for (const p of preconditions) {
      const event = p.event === "update" ? "onUpdate" : "onDelete";
      const part = unrenderableSavePreconditionPart(p.predicate);
      if (part) {
        diags.push({
          severity: "error",
          code: "loom.save-precondition-expr-invalid",
          message: diagMessage("loom.save-precondition-expr-invalid", {
            aggregate: agg.name,
            event,
            part,
          }),
          source,
          origin: p.origin ?? agg.origin,
        });
      }
      const declaredFields = errors.get(p.error);
      if (declaredFields !== undefined && declaredFields > 0) {
        diags.push({
          severity: "error",
          code: "loom.save-precondition-error-has-fields",
          message: diagMessage("loom.save-precondition-error-has-fields", {
            aggregate: agg.name,
            event,
            error: p.error,
          }),
          source,
          origin: p.origin ?? agg.origin,
        });
      }
      if (!isStdlibError(p.error) && declaredFields === undefined) {
        diags.push({
          severity: "error",
          code: "loom.save-precondition-unknown-error",
          message: diagMessage("loom.save-precondition-unknown-error", {
            aggregate: agg.name,
            event,
            error: p.error,
          }),
          source,
          origin: p.origin ?? agg.origin,
        });
      }
    }
    const tokens = savePreconditionTokenFields(agg);
    if (tokens.length > 1) {
      diags.push({
        severity: "error",
        code: "loom.save-precondition-token-ambiguous",
        message: diagMessage("loom.save-precondition-token-ambiguous", {
          aggregate: agg.name,
          fields: tokens.map((f) => f.name).join("', '"),
        }),
        source,
        origin: agg.origin,
      });
    }
  }
}
