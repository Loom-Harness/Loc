// What a hand-written (`extern`) handler's body returns, as its contract types it:
// domain values, the ones a bodied handler's `return` holds.  The route serializes
// them and applies the masks, so the body never does.
//
//   Order              `ReadOnlyOrder`: the class, or a row a gated function returned
//   Order[], Order?    `ReadOnlyOrder[]`, `ReadOnlyOrder | null`
//   Summary            the record, its fields in domain form
//   Order or OutOfStock
//                      `{ type: "Order"; value: ReadOnlyOrder } | { type: "OutOfStock"; sku: string }`
//
// The types are `answerWire`'s arguments, and `answerWire` is what refuses one that
// is not.

import { readOnlyRow } from "../../../generator/typescript/gates-builder.js";
import {
  aggregateBaseModule,
  aggregateModule,
  barrel,
  contextModules,
} from "../../../generator/typescript/layout.js";
import { renderModuleType } from "../../../generator/typescript/render-module-expr.js";
import { genericShape } from "../../../ir/stdlib/generics.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import {
  type BoundedContextIR,
  isPayloadDeclKind,
  type TypeIR,
} from "../../../ir/types/loom-ir.js";
import { normalizeHandlerReturn } from "../../../ir/util/handler-contracts.js";
import { findValueObjectInScope } from "../../../ir/util/reachable-types.js";

/** The module that declares the entity-shaped model type `name`: an aggregate, a part,
 *  an event, or a record of the context, which has no domain class on this backend. */
function entityModule(name: string, ctx: BoundedContextIR): string {
  if (ctx.aggregates.some((a) => a.name === name)) return aggregateModule(name);
  const root = ctx.aggregates.find((a) => a.parts.some((p) => p.name === name));
  // A part is declared in its root's module: the generated base of an `extern` root.
  if (root) {
    return root.operations.some((o) => o.extern)
      ? aggregateBaseModule(root.name)
      : aggregateModule(root.name);
  }
  if (ctx.events.some((e) => e.name === name)) return barrel("events");
  if ([...ctx.payloads, ...ctx.projections].some((r) => r.name === name))
    return contextModules(ctx.name).recordTypes;
  throw new Error(`a hand-written handler's contract names '${name}', which no module declares`);
}

/** `t` as a hand-written body's contract types it: every model type's name is a
 *  reference to the module that declares it. */
export const modelType = (t: TypeIR, ctx: BoundedContextIR): string =>
  renderModuleType(
    t,
    () => barrel("value-objects"),
    (name) => entityModule(name, ctx),
  );

export function hatchResultTs(t: TypeIR, ctx: BoundedContextIR): string {
  switch (t.kind) {
    case "optional":
      return `${hatchResultTs(t.inner, ctx)} | null`;
    case "array": {
      const element = hatchResultTs(t.element, ctx);
      return element.includes(" | ") ? `(${element})[]` : `${element}[]`;
    }
    case "genericInstance":
      return `{ ${genericShape(t.ctor)
        .fields(t.arg)
        .map((f) => `${f.name}: ${hatchResultTs(f.type, ctx)}`)
        .join("; ")} }`;
    case "union":
      return t.variants.map((v) => armTs(v, ctx)).join(" | ");
    case "entity": {
      // `OrderResponse` is what an `Order` is answered as.
      const own = normalizeHandlerReturn(t, ctx) ?? t;
      const agg =
        own.kind === "entity" ? ctx.aggregates.find((a) => a.name === own.name) : undefined;
      return agg ? readOnlyRow(agg, ctx) : modelType(own, ctx);
    }
    case "primitive":
    case "id":
    case "enum":
    case "valueobject":
    case "none":
    case "slot":
    case "action":
      return modelType(t, ctx);
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** Whether `null` is a value of the declared result: an optional one, or `json`. */
export const mayBeNothing = (t: TypeIR): boolean =>
  t.kind === "optional" || (t.kind === "primitive" && t.name === "json");

/** One arm: a record's or a value object's fields stand beside its `type`, any other
 *  value under `value`, where a row keeps its class. */
function armTs(v: TypeIR, ctx: BoundedContextIR): string {
  const tag = `type: ${JSON.stringify(variantTag(v))}`;
  if (v.kind === "none") return `{ ${tag} }`;
  const fields =
    v.kind === "valueobject"
      ? findValueObjectInScope(ctx, v.name)?.fields
      : v.kind === "entity" && isPayloadDeclKind(v.declKind)
        ? ctx.payloads.find((p) => p.name === v.name)?.fields
        : undefined;
  return fields
    ? `{ ${[tag, ...fields.map((f) => `${f.name}: ${modelType(f.type, ctx)}${f.optional && f.type.kind !== "optional" ? " | null" : ""}`)].join("; ")} }`
    : `{ ${tag}; value: ${hatchResultTs(v, ctx)} }`;
}
