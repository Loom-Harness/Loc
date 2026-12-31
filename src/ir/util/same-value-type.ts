// Whether two declared types carry the same value.

import type { TypeIR } from "../types/loom-ir.js";

const bare = (t: TypeIR): TypeIR => (t.kind === "optional" ? t.inner : t);

/** Two types carry the same value, optionality aside — the record field a
 *  same-named operation param prefills from.  A param may be optional where the
 *  field is required (or the reverse); the value still round-trips. */
export function sameValueType(a: TypeIR, b: TypeIR): boolean {
  const x = bare(a);
  const y = bare(b);
  if (x.kind !== y.kind) return false;
  switch (x.kind) {
    case "primitive":
      return x.name === (y as typeof x).name;
    case "id":
      return x.targetName === (y as typeof x).targetName;
    case "enum":
    case "valueobject":
      return x.name === (y as typeof x).name;
    case "array":
      return sameValueType(x.element, (y as typeof x).element);
    default:
      return false;
  }
}

/** The names among `params` that change a stored field of the same name and type:
 *  a form that shows no value for one hides what is stored. */
export function storedParams(
  fields: readonly { readonly name: string; readonly type: TypeIR }[],
  params: readonly { readonly name: string; readonly type: TypeIR }[],
): string[] {
  return params
    .filter((p) => fields.some((f) => f.name === p.name && sameValueType(f.type, p.type)))
    .map((p) => p.name);
}
