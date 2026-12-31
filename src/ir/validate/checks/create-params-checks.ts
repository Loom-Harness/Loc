import { diagMessage } from "../../../diagnostics/messages.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { rowVersionGuarded } from "../../enrich/version-check.js";
import {
  createInputFields,
  declaredCreateParamNames,
  forCreateInput,
  isRequiredCreateInput,
} from "../../enrich/wire-projection.js";
import { createBodyEffect, overwrittenInputs } from "../../plan/create-body.js";
import { inputOnlyCreateParams } from "../../plan/input-only-create.js";
import type {
  BoundedContextIR,
  EnrichedAggregateIR,
  FieldIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { isConstantDefault } from "../../util/constant-default.js";
import { stampedFields } from "../../util/stamped-fields.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// A declared `create(…)`'s parameter list IS the create input.
//
// On a state-based aggregate, a non-empty canonical `create(p1, p2, …)` narrows
// `POST /<plural>` — wire schema, route binding, OpenAPI, generated clients,
// the domain factory and the frontend `CreateForm` — to exactly the fields it
// lists (`declaredCreateParamNames` / `buildCreateInput`,
// `src/ir/enrich/wire-projection.ts`).  Every other field is initialised by
// the factory:
//
//     aggregate Appointment {
//       minutes: int
//       status: AppointmentStatus = Requested   // → Requested, never the client's
//       notes: string?                          // → null
//       create(minutes: int) { }
//     }
//
// Two shapes have no honest emission, and are refused here:
//
//   1. A param that names no client-suppliable field — no such field, or one
//      the server owns (`protected` / `stamped` / `internal` / `token`), or one whose type
//      differs from the param's.  The param is the wire slot of a FIELD; a
//      free-standing param has nowhere to land, unless the create's body reads
//      it: then it is input only (`src/ir/plan/input-only-create.ts`), carried
//      on the request and never stored.
//   2. A field the list leaves out that the factory cannot initialise: a
//      required one (non-nullable, no default, not a `bool` / collection), or
//      one whose default is not a compile-time constant (`now()`,
//      `currentUser.*`, a value-object constructor) — the factory has no
//      clock, principal or wire-shape carrier to evaluate it with.  Filling
//      either with the type's zero would be a fabricated value.  A body that
//      assigns the field on every path gives it one (`createBodyEffect`).
//
// A third shape is a value the client sends and the body then replaces without
// reading it (`overwrittenInputs`): it is refused rather than dropped without a
// word, for a listed parameter and for a field an empty list lets in.
//
// `create()` (the empty list) keeps the full field-derived input, and an
// event-sourced create's params are its command payload on a separate path —
// neither is narrowed, so neither is checked here.
// ---------------------------------------------------------------------------

/** A type with its outer `optional` peeled, plus whether it was nullable. */
function nullableBase(t: TypeIR, optionalFlag = false): { base: TypeIR; nullable: boolean } {
  if (t.kind === "optional") return { base: t.inner, nullable: true };
  return { base: t, nullable: optionalFlag };
}

/** Structural type equality, ignoring source spans and `unchecked`: that word
 *  says how the FIELD's reference is stored, and a parameter cannot carry it —
 *  its type is the `X id` the client sends either way. */
function sameType(a: TypeIR, b: TypeIR): boolean {
  const strip = (t: TypeIR): string =>
    JSON.stringify(t, (k, v) => (k === "origin" || k === "unchecked" ? undefined : v));
  return strip(a) === strip(b);
}

/** Whether the factory can initialise a field the narrowed list leaves out. */
function factoryCanInitialise(f: FieldIR, stamped: ReadonlySet<string>): boolean {
  if (stamped.has(f.name)) return true;
  if (f.default !== undefined) return isConstantDefault(f.default);
  return !isRequiredCreateInput(f);
}

export function validateDeclaredCreateParams(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const agg of ctx.aggregates as EnrichedAggregateIR[]) {
    const declared = declaredCreateParamNames(agg);
    const create = canonicalCreate(agg);
    if (!create) continue;
    const source = `${ctx.name}/aggregate ${agg.name}.create`;
    const inputs = createInputFields(agg).map((f) => f.name);
    for (const field of overwrittenInputs(agg, inputs)) {
      diags.push({
        severity: "error",
        code: "loom.create-param-overwritten",
        message: declared
          ? diagMessage("loom.create-param-overwritten", { agg: agg.name, field })
          : diagMessage("loom.create-param-overwritten#unlisted", { agg: agg.name, field }),
        source,
        origin: create.origin,
      });
    }
    // An `onCreate` stamp runs at the save, after the body, and the save mints
    // the row version.
    const stamped = stampedFields(agg);
    for (const field of createBodyEffect(agg, []).targets) {
      const minted = field === ROW_VERSION_FIELD && rowVersionGuarded(agg);
      if (!minted && !stamped.has(field)) continue;
      diags.push({
        severity: "error",
        code: "loom.create-param-overwritten",
        message: minted
          ? diagMessage("loom.create-param-overwritten#version", { agg: agg.name, field })
          : diagMessage("loom.create-param-overwritten#stamped", { agg: agg.name, field }),
        source,
        origin: create.origin,
      });
    }
    if (!declared) continue;
    const suppliable = new Map(forCreateInput(agg.fields).map((f) => [f.name, f] as const));
    const inputOnly = new Set(inputOnlyCreateParams(agg).map((p) => p.name));

    for (const p of create.params) {
      const field = suppliable.get(p.name);
      if (!field && inputOnly.has(p.name)) continue;
      if (!field) {
        const owned = agg.fields.find((f) => f.name === p.name);
        if (agg.contains.some((c) => c.name === p.name)) {
          diags.push({
            severity: "error",
            code: "loom.create-param-not-a-field",
            message: diagMessage("loom.create-param-not-a-field#containment", {
              agg: agg.name,
              param: p.name,
            }),
            source,
            origin: create.origin,
          });
          continue;
        }
        diags.push({
          severity: "error",
          code: "loom.create-param-not-a-field",
          message: owned
            ? diagMessage("loom.create-param-not-a-field#server-owned", {
                agg: agg.name,
                param: p.name,
                access: owned.access ?? "protected",
              })
            : diagMessage("loom.create-param-not-a-field", {
                agg: agg.name,
                param: p.name,
                fields: [...suppliable.keys()].map((n) => `\`${n}\``).join(", "),
              }),
          source,
          origin: create.origin,
        });
        continue;
      }
      const fieldT = nullableBase(field.type, field.optional === true);
      const paramT = nullableBase(p.type);
      if (fieldT.nullable !== paramT.nullable || !sameType(fieldT.base, paramT.base)) {
        diags.push({
          severity: "error",
          code: "loom.create-param-not-a-field",
          message: diagMessage("loom.create-param-not-a-field#type", {
            agg: agg.name,
            param: p.name,
          }),
          source,
          origin: create.origin,
        });
      }
    }

    const omitted = [...suppliable.values()].filter(
      (f) => !declared.has(f.name) && !factoryCanInitialise(f, stamped),
    );
    const body = createBodyEffect(
      agg,
      omitted.map((f) => f.name),
    );
    for (const f of omitted) {
      if (!body.unassigned.has(f.name)) {
        if (!body.readEarly.has(f.name)) continue;
        diags.push({
          severity: "error",
          code: "loom.create-param-required-omitted",
          message: diagMessage("loom.create-param-required-omitted#read-early", {
            agg: agg.name,
            field: f.name,
          }),
          source,
          origin: f.origin ?? create.origin,
        });
        continue;
      }
      diags.push({
        severity: "error",
        code: "loom.create-param-required-omitted",
        message:
          f.default !== undefined
            ? diagMessage("loom.create-param-required-omitted#default", {
                agg: agg.name,
                field: f.name,
              })
            : diagMessage("loom.create-param-required-omitted", {
                agg: agg.name,
                field: f.name,
              }),
        source,
        origin: f.origin ?? create.origin,
      });
    }
  }
}
