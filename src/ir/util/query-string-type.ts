// The parameter types a query string carries as one scalar: a primitive below,
// an `X id` or an enum, optionally `T?`.  A body read passes such a parameter as
// it is; an array or value-object parameter has no spelling there.

import type { TypeIR } from "../types/loom-ir.js";

const QUERY_STRING_PRIMITIVES = [
  "string",
  "int",
  "long",
  "bool",
  "decimal",
  "money",
  "date",
  "datetime",
  "guid",
];

export function isQueryStringType(t: TypeIR): boolean {
  if (t.kind === "optional") return isQueryStringType(t.inner);
  if (t.kind === "id" || t.kind === "enum") return true;
  return t.kind === "primitive" && QUERY_STRING_PRIMITIVES.includes(t.name);
}
