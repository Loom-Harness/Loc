// Which context a reference names (`FromContext`).  The enrichment pass and the
// plan both ask it; the declaration itself is found in
// `src/ir/plan/declaration-home.ts`.

import type { BoundedContextIR, FromContext, TypeIR } from "../types/loom-ir.js";

/** The context `ref`, written in `from`, names: `from` itself unless the
 *  reference carries another.  Undefined when that one is not in `contexts`. */
export function homeOf<C extends Pick<BoundedContextIR, "name">>(
  ref: FromContext,
  from: C,
  contexts: readonly C[],
): C | undefined {
  if (ref.context === undefined || ref.context === from.name) return from;
  return contexts.find((c) => c.name === ref.context);
}

/** The aggregate an `exists` in `here` reads a row of, by its context and its name.  A
 *  lookup by the name alone finds a namesake, whose masks, gates and rules are not the
 *  row's (`test/system/exists-name-census.test.ts`). */
export const quantifiedKey = (
  x: { readonly aggregate: string } & FromContext,
  here: string,
): string => `${x.context ?? here}.${x.aggregate}`;

/** `type`, written in `home`, as a reader outside it names it: what `home` declares
 *  itself carries its context.  A root-level or built-in name is the same everywhere. */
export function seenOutside(type: TypeIR, home: BoundedContextIR): TypeIR {
  switch (type.kind) {
    case "array":
      return { ...type, element: seenOutside(type.element, home) };
    case "optional":
      return { ...type, inner: seenOutside(type.inner, home) };
    case "genericInstance":
      return { ...type, arg: seenOutside(type.arg, home) };
    case "union":
      return { ...type, variants: type.variants.map((v) => seenOutside(v, home)) };
    case "id":
      return type.context === undefined && declaresOwn(home, type.targetName)
        ? { ...type, context: home.name }
        : type;
    case "enum":
    case "valueobject":
    case "entity":
      return type.context === undefined && declaresOwn(home, type.name)
        ? { ...type, context: home.name }
        : type;
    default:
      return type;
  }
}

const declaresOwn = (c: BoundedContextIR, name: string): boolean =>
  [
    ...c.aggregates,
    ...c.aggregates.flatMap((a) => a.parts),
    ...c.enums,
    ...c.valueObjects,
    ...c.payloads,
    ...c.projections,
    ...c.workflows,
  ].some(
    (d: { name: string; systemLevel?: boolean; builtin?: true }) =>
      d.name === name && d.systemLevel !== true && d.builtin !== true,
  );
