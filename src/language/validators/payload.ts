// Payload-declaration checks (payload-transport-layer.md, phase P1).
//
// Model-level so the name-collision rule can see a context's payloads
// alongside its value objects and events — all three are structural type
// names that share a namespace and would be ambiguous if duplicated.
// P1 payloads are flat structural records; union / generic rules arrive
// with P3 / P4, so the checks here are deliberately narrow: name
// uniqueness and well-formed field lists.  Names at the model root are shared
// across files, so their uniqueness is an IR check
// (`ir/validate/checks/root-type-name-checks.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { BoundedContext, Model, PayloadDecl } from "../generated/ast.js";
import { isBoundedContext, isEventDecl, isPayloadDecl, isValueObject } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkPayloads(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isBoundedContext(node)) checkContextPayloads(node, accept);
    else if (isPayloadDecl(node)) {
      checkPayloadFieldNames(node, accept);
      checkPayloadMasks(node, accept);
      checkPayloadIdField(node, accept);
    }
  }
}

/** Only a request record names its target by a field called `id`.  A
 *  `response` record's leading `id` is the aggregate's identity the
 *  serializer writes itself, and a `payload` or `error` record has no row to
 *  name, so on those kinds `id` stays the reserved identity word. */
function checkPayloadIdField(p: PayloadDecl, accept: ValidationAcceptor): void {
  if (p.kind === "command" || p.kind === "query") return;
  for (const f of p.fields) {
    if (f.name !== "id") continue;
    accept("error", diagMessage("loom.payload-id-field", { kind: p.kind, payload: p.name }), {
      node: f,
      property: "name",
      code: "loom.payload-id-field",
    });
  }
}

/** A payload field cannot declare `mask unless`.  A read mask belongs to the
 *  aggregate or part field that holds the value: every serializer redacts by
 *  the aggregate's masks, and a declared `<Agg>Response` record takes its
 *  masks from them (`declaredResponseFor`).  A mask written on the record
 *  itself would be one no serializer applies. */
function checkPayloadMasks(p: PayloadDecl, accept: ValidationAcceptor): void {
  for (const f of p.fields) {
    if (!f.maskUnless) continue;
    accept(
      "error",
      diagMessage("loom.field-mask-on-payload", { kind: p.kind, payload: p.name, field: f.name }),
      { node: f, property: "maskUnless", code: "loom.field-mask-on-payload" },
    );
  }
}

function checkContextPayloads(ctx: BoundedContext, accept: ValidationAcceptor): void {
  // Names already taken by value objects / events in this context — a
  // payload may not collide with them (shared structural-type namespace).
  const peerNames = new Map<string, string>();
  for (const m of ctx.members) {
    if (isValueObject(m)) peerNames.set(m.name, "value object");
    else if (isEventDecl(m)) peerNames.set(m.name, "event");
  }

  const seen = new Set<string>();
  for (const m of ctx.members) {
    if (!isPayloadDecl(m)) continue;

    // Rule 1 — no two payloads in a context share a name, and a payload
    // may not shadow a value object / event of the same name.
    if (seen.has(m.name)) {
      accept(
        "error",
        diagMessage("loom.payload-name-conflict#duplicate-payload-in-context", {
          name: m.name,
          ctxName: ctx.name,
        }),
        {
          node: m,
          property: "name",
          code: "loom.payload-name-conflict",
        },
      );
    } else if (peerNames.has(m.name)) {
      accept(
        "error",
        diagMessage("loom.payload-name-conflict#payload-collides-with-a", {
          name: m.name,
          peerNames: peerNames.get(m.name),
          ctxName: ctx.name,
        }),
        { node: m, property: "name", code: "loom.payload-name-conflict" },
      );
    }
    seen.add(m.name);
  }
}

/** Field names within a payload record are distinct. */
function checkPayloadFieldNames(p: PayloadDecl, accept: ValidationAcceptor): void {
  const fieldNames = new Set<string>();
  for (const f of p.fields) {
    if (fieldNames.has(f.name)) {
      accept(
        "error",
        diagMessage("loom.payload-duplicate-field", { name: f.name, mName: p.name }),
        {
          node: f,
          property: "name",
          code: "loom.payload-duplicate-field",
        },
      );
    }
    fieldNames.add(f.name);
  }
}
