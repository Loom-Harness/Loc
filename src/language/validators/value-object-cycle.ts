// `loom.valueobject-recursive` — a value object that holds itself.
//
// A value object's fields become columns of the row that owns it, so one that
// reaches itself through single fields has no finite set of columns.  A list is
// stored as one document column, and ends the chain.
//
// A default may build the record it stands in (`kids: S[] = []`), but not one that leaves
// the same field out: that takes the default again, and no value is ever built.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  isBuilderCall,
  isProperty,
  isValueObject,
  type Model,
  type Property,
  type ValueObject,
} from "../generated/ast.js";
import { resolveTypeRef, type Ty } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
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

/** A record field a construction may leave out. */
type Defaulted = Property & { default: NonNullable<Property["default"]> };

const isDefaulted = (n: AstNode): n is Defaulted =>
  isProperty(n) && (n as Property).default !== undefined;

/** The fields whose defaults the default of `field` takes: those each construction in it
 *  leaves out. */
function takes(field: Defaulted): Defaulted[] {
  return AstUtils.streamAst(field.default)
    .filter(isBuilderCall)
    .toArray()
    .flatMap((built) => {
      const t = typingFor(built).synthAt(built);
      const record =
        t?.kind === "valueobject"
          ? t.ref?.members
          : t?.kind === "record" && t.shape.of === "payload"
            ? t.shape.ref.fields
            : t?.kind === "record" && t.shape.of === "part"
              ? t.shape.ref.members
              : undefined;
      const fields = ((record ?? []) as AstNode[]).filter(isProperty) as Property[];
      // An entry without a name fills the field at its place, as in `lowerBuilderCallAsCall`.
      const given = new Set(built.entries.map((e, i) => e.name || fields[i]?.name));
      return fields.filter(isDefaulted).filter((f) => !given.has(f.name));
    });
}

export function checkDefaultCycles(model: Model, accept: ValidationAcceptor): void {
  const step = (f: Defaulted): string => `${(f.$container as { name?: string }).name}.${f.name}`;
  for (const field of modelContents(model)) {
    if (!isDefaulted(field)) continue;
    const seen = new Set<Defaulted>();
    const back = (from: Defaulted): string[] | undefined => {
      for (const next of takes(from)) {
        if (next === field) return [step(from), step(field)];
        if (seen.has(next)) continue;
        seen.add(next);
        const rest = back(next);
        if (rest) return [step(from), ...rest];
      }
      return undefined;
    };
    const path = back(field);
    if (!path) continue;
    accept("error", diagMessage("loom.valueobject-recursive#default", { path: path.join(" → ") }), {
      node: field,
      property: "default",
      code: "loom.valueobject-recursive",
    });
  }
}
