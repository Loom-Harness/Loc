// What a page's address can hold of a state field (`state persist: url { … }`).
//
// An address is text: a field of one value, an optional one or a list of them has a
// spelling there, one with fields of its own has none.  The check that refuses the others
// (`loom.state-url-field-invalid`) and the React page that reads and writes the address
// (`src/generator/react/url-state.ts`) ask here.

import type { StateFieldIR, TypeIR } from "../types/loom-ir.js";

/** A type whose values one text spells. */
export type UrlScalar = Extract<TypeIR, { kind: "primitive" | "id" | "enum" }>;

export interface UrlFieldShape {
  readonly form: "value" | "list";
  /** The field may hold no value at all. */
  readonly optional: boolean;
  /** What one text stands for. */
  readonly scalar: UrlScalar;
}

const isScalar = (t: TypeIR): t is UrlScalar =>
  t.kind === "id" ||
  t.kind === "enum" ||
  (t.kind === "primitive" && t.name !== "json" && t.name !== "File");

/** How the address holds a field of type `t`, `undefined` where it cannot. */
export function urlFieldShape(t: TypeIR): UrlFieldShape | undefined {
  const optional = t.kind === "optional";
  const held = optional ? t.inner : t;
  const scalar = held.kind === "array" ? held.element : held;
  if (!isScalar(scalar)) return undefined;
  return { form: held.kind === "array" ? "list" : "value", optional, scalar };
}

/** The fields of a page its address holds. */
export const urlState = (state: readonly StateFieldIR[]): StateFieldIR[] =>
  state.filter((f) => f.persist === "url");
