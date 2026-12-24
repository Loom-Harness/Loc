// What a hand-written (`extern`) handler's body returns, as its contract types it:
// domain values, the ones a bodied handler's `return` holds.  The route serializes
// them and applies the masks, so the body never does.
//
//   Order              the class, `Order`
//   Order[], Order?    `Order[]`, `Order | null`
//   Summary            the record, its fields in domain form
//   Order or OutOfStock
//                      `{ type: "Order"; value: Order } | { type: "OutOfStock"; sku: string }`
//
// The types are `answerWire`'s arguments, and `answerWire` is what refuses one that
// is not.  A model type's name is written bare: `spellModelTypes` imports it.

import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { genericShape } from "../../../ir/stdlib/generics.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import {
  type BoundedContextIR,
  isPayloadDeclKind,
  type TypeIR,
} from "../../../ir/types/loom-ir.js";
import { normalizeHandlerReturn } from "../../../ir/util/handler-contracts.js";
import { findValueObjectInScope } from "../../../ir/util/reachable-types.js";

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
    case "entity":
      // `OrderResponse` is what an `Order` is answered as.
      return renderTsType(normalizeHandlerReturn(t, ctx) ?? t);
    case "primitive":
    case "id":
    case "enum":
    case "valueobject":
    case "none":
    case "slot":
    case "action":
      return renderTsType(t);
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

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
    ? `{ ${[tag, ...fields.map((f) => `${f.name}: ${renderTsType(f.type)}${f.optional && f.type.kind !== "optional" ? " | null" : ""}`)].join("; ")} }`
    : `{ ${tag}; value: ${hatchResultTs(v, ctx)} }`;
}
