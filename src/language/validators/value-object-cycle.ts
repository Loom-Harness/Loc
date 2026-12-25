// `loom.valueobject-recursive` — a value object that holds itself.
//
// A value object's fields become columns of the row that owns it, so one that
// reaches itself through single fields has no finite set of columns.  A list is
// stored as one document column, and ends the chain.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  isProperty,
  isValueObject,
  type Model,
  type Property,
  type ValueObject,
} from "../generated/ast.js";
import { resolveTypeRef, type Ty } from "../type-system.js";
import { modelContents } from "./model-contents.js";

/** The value object a field holds one of. */
function heldBy(p: Property): ValueObject | undefined {
  const t: Ty = resolveTypeRef(p.type);
  const one = t.kind === "optional" ? t.inner : t;
  return one.kind === "valueobject" ? one.ref : undefined;
}

export function checkValueObjectCycles(model: Model, accept: ValidationAcceptor): void {
  for (const vo of modelContents(model)) {
    if (!isValueObject(vo)) continue;
    for (const field of vo.members.filter(isProperty)) {
      const path = pathBack(vo, field, new Set());
      if (!path) continue;
      accept("error", diagMessage("loom.valueobject-recursive", { path: path.join(" → ") }), {
        node: field,
        property: "name",
        code: "loom.valueobject-recursive",
      });
    }
  }
}

/** The fields from `field` to a value of `vo`, each as `Type.field`. */
function pathBack(vo: ValueObject, field: Property, seen: Set<ValueObject>): string[] | undefined {
  const held = heldBy(field);
  if (!held) return undefined;
  const owner = field.$container as ValueObject;
  const step = `${owner.name}.${field.name}`;
  if (held === vo) return [step, vo.name];
  if (seen.has(held)) return undefined;
  seen.add(held);
  for (const next of held.members.filter(isProperty)) {
    const rest = pathBack(vo, next, seen);
    if (rest) return [step, ...rest];
  }
  return undefined;
}
