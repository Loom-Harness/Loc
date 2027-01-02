import type { ExprIR, TypeIR } from "../types/loom-ir.js";

/** `value` with `f` applied to each value it may come to, beside the type the place
 *  of that value takes: through parentheses, a ternary, a `match` and a list. */
export function mapValues(
  value: ExprIR,
  slot: TypeIR | undefined,
  f: (value: ExprIR, slot: TypeIR | undefined) => ExprIR,
): ExprIR {
  const into = (v: ExprIR): ExprIR => mapValues(v, slot, f);
  switch (value.kind) {
    case "paren":
      return { ...value, inner: into(value.inner) };
    case "ternary":
      // biome-ignore lint/suspicious/noThenProperty: `then` is the IR ternary's branch field, not a thenable.
      return { ...value, then: into(value.then), otherwise: into(value.otherwise) };
    case "match": {
      const arms = value.arms.map((a) => ({ ...a, value: into(a.value) }));
      const otherwise = value.otherwise ? { otherwise: into(value.otherwise) } : {};
      if (!value.variantArms) return { ...value, arms, ...otherwise };
      const variantArms = value.variantArms.map((a) => ({ ...a, value: into(a.value) }));
      return { ...value, arms, variantArms, ...otherwise };
    }
    case "list": {
      const type = slot?.kind === "optional" ? slot.inner : slot;
      const element = type?.kind === "array" ? type.element : undefined;
      return { ...value, elements: value.elements.map((e) => mapValues(e, element, f)) };
    }
    default:
      return f(value, slot);
  }
}

/** `value` for a place that takes `slot`: a record built in a ui goes out as the
 *  server reads it, so where a union is taken it says which variant it is. */
export const asVariant = (value: ExprIR, slot: TypeIR | undefined): ExprIR =>
  mapValues(value, slot, (v, at) => {
    const type = at?.kind === "optional" ? at.inner : at;
    const tagged = (record: string, fields: { name: string; value: ExprIR }[]): ExprIR =>
      type?.kind === "union" || (type?.kind === "entity" && type.name !== record)
        ? {
            kind: "object",
            fields: [
              { name: "type", value: { kind: "literal", lit: "string", value: record } },
              ...fields,
            ],
          }
        : v;
    if (v.kind === "object" && v.record !== undefined) return tagged(v.record, v.fields);
    if (v.kind === "call" && v.callKind === "value-object-ctor")
      return tagged(
        v.name,
        v.args.map((a, i) => ({ name: v.argNames![i]!, value: a })),
      );
    return v;
  });
