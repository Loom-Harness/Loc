// The size check of a state folded from events.
//
//   operation add(x: decimal(5, 2)) { emit Added { … x: x } }     // 900 + 50 + 60
//
// Each event fits, and their sum does not.  A stream stores only the events, so its save
// writes the folded state's numbers as a row would, before it appends: a state that does
// not fit is refused then, and not by the next read.

import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  EntityPartIR,
  FieldIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../ir/util/reachable-types.js";
import { lines } from "../../util/code-builder.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { domainClassType } from "./render-module-expr.js";
import { serializeField } from "./repository-document-builder.js";

/** Whether a value of `t` holds a `decimal` or a `money`, on its own or in a list or
 *  value object. */
export function holdsFractions(
  t: TypeIR,
  ctx: BoundedContextIR,
  entered: readonly string[] = [],
): boolean {
  switch (t.kind) {
    case "optional":
      return holdsFractions(t.inner, ctx, entered);
    case "array":
      return holdsFractions(t.element, ctx, entered);
    case "primitive":
      return t.name === "decimal" || t.name === "money";
    case "valueobject": {
      if (entered.includes(t.name)) return false;
      const object = findValueObjectInScope(ctx, t.name);
      return !!object?.fields.some((f) => holdsFractions(f.type, ctx, [...entered, t.name]));
    }
    // None of these holds a number, or no event field is declared as one.
    case "id":
    case "enum":
    case "entity":
    case "genericInstance":
    case "union":
    case "slot":
    case "action":
    case "none":
      return false;
    default: {
      const never: never = t;
      return never;
    }
  }
}

const optionalType = (f: FieldIR): TypeIR =>
  f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type;

/** `void { … }` over the numbers of `of`, or undefined when it holds none. */
export function fitsStatement(
  of: string,
  fields: readonly FieldIR[],
  ctx: BoundedContextIR,
  parts: readonly string[] = [],
): string | undefined {
  const entries = [
    ...fields
      .filter((f) => holdsFractions(f.type, ctx))
      .map((f) => `${f.name}: ${serializeField(optionalType(f), `${of}.${f.name}`, ctx)}`),
    ...parts,
  ];
  return entries.length === 0 ? undefined : `  void { ${entries.join(", ")} };`;
}

export interface FoldedSizeCheck {
  /** The line of the save. */
  readonly call: readonly string[];
  /** The functions it calls, for the module. */
  readonly functions: readonly string[];
}

/** The check of an event-sourced aggregate's save: `<agg>Fits(aggregate)`, and one
 *  function for each part that holds a number. */
export function foldedSizeCheck(agg: EnrichedAggregateIR, ctx: BoundedContextIR): FoldedSizeCheck {
  const name = (e: AggregateIR | EntityPartIR): string => `${DOMAIN_NAMES.ts.stem(e.name)}Fits`;
  const functions: string[] = [];
  const checked = new Map<AggregateIR | EntityPartIR, boolean>();
  const check = (e: AggregateIR | EntityPartIR): boolean => {
    const known = checked.get(e);
    if (known !== undefined) return known;
    checked.set(e, false);
    const parts = e.contains.flatMap((c) => {
      const part = agg.parts.find((p) => p.name === c.partName);
      if (!part || !check(part)) return [];
      const at = `a.${c.name}`;
      const one = `${name(part)}(${at})`;
      return [
        `${c.name}: ${c.collection ? `${at}.map((e) => ${name(part)}(e))` : c.optional ? `${at} == null ? null : ${one}` : one}`,
      ];
    });
    const statement = fitsStatement("a", e.fields, ctx, parts);
    if (statement === undefined) return false;
    checked.set(e, true);
    functions.push(
      lines(
        `/** Refuses a folded ${e.name} whose number does not fit its declared size. */`,
        `function ${name(e)}(a: ${domainClassType(agg, e)}): void {`,
        statement,
        "}",
        "",
      ),
    );
    return true;
  };
  return check(agg)
    ? { call: [`${name(agg)}(aggregate);`], functions }
    : { call: [], functions: [] };
}
