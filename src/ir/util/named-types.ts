import type { TypeIR } from "../types/loom-ir.js";

/** The named types `t` mentions: `X id` names X; a value object, enum or
 *  record names itself. */
export function namedTypes(t: TypeIR): string[] {
  switch (t.kind) {
    case "id":
      return [t.targetName];
    case "enum":
    case "valueobject":
    case "entity":
      return [t.name];
    case "array":
      return namedTypes(t.element);
    case "optional":
      return namedTypes(t.inner);
    case "genericInstance":
      return namedTypes(t.arg);
    case "union":
      return t.variants.flatMap(namedTypes);
    case "action":
      return t.arg ? namedTypes(t.arg) : [];
    case "primitive":
    case "none":
    case "slot":
      return [];
    default: {
      const never: never = t;
      return never;
    }
  }
}
