import type { ExprIR, TypeIR } from "../types/loom-ir.js";

/** `value` for a place that takes `slot`: a record built in a ui goes out as the
 *  server reads it, so where a union is taken it says which variant it is. */
export function asVariant(value: ExprIR, slot: TypeIR | undefined): ExprIR {
  const type = slot?.kind === "optional" ? slot.inner : slot;
  if (!type) return value;
  const tagged = (record: string, fields: { name: string; value: ExprIR }[]): ExprIR => ({
    kind: "object",
    fields: [{ name: "type", value: { kind: "literal", lit: "string", value: record } }, ...fields],
  });
  const holds = (record: string): boolean =>
    type.kind === "union" || (type.kind === "entity" && type.name !== record);
  switch (value.kind) {
    case "object":
      return value.record !== undefined && holds(value.record)
        ? tagged(value.record, value.fields)
        : value;
    case "call":
      return value.callKind === "value-object-ctor" && holds(value.name)
        ? tagged(
            value.name,
            value.args.map((a, i) => ({ name: value.argNames![i]!, value: a })),
          )
        : value;
    case "paren":
      return { ...value, inner: asVariant(value.inner, type) };
    case "ternary":
      return {
        ...value,
        // biome-ignore lint/suspicious/noThenProperty: `then` is the IR ternary's branch field, not a thenable.
        then: asVariant(value.then, type),
        otherwise: asVariant(value.otherwise, type),
      };
    case "list":
      return type.kind === "array"
        ? { ...value, elements: value.elements.map((e) => asVariant(e, type.element)) }
        : value;
    default:
      return value;
  }
}
