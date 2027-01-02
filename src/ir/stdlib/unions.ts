/**
 * Discriminated-union helpers (payload-transport-layer.md, P4).
 *
 * The P4 analogue of `generics.ts`: the single source of truth for how a
 * `union` TypeIR is canonicalized, keyed, and tagged on the wire.  Both union
 * surfaces lower to the same `union` TypeIR —
 *   - anonymous `A or B` in any type position, and
 *   - named `payload Foo = A or B` (whose arms are these variants)
 * — so every consumer (the
 * duplicate-variant check, the `match`-exhaustiveness check, and every
 * backend's tagged-wire emitter) reads one shape.
 *
 * Pure and dependency-free.
 */

import { upperFirst } from "../../util/naming.js";
import type { TypeIR } from "../types/loom-ir.js";
import { declaredEvent, declaredName, eventIdent, idTypeName } from "../util/view-names.js";

/** The unit variant of an absence: `T?` inside a union contributes `none`. */
const OPTION_NONE: TypeIR = { kind: "none" };

/** Stable structural key for a type — used to detect duplicate union variants
 *  and (later) to dedupe monomorphized union payloads.  A `union`'s key sorts
 *  its variant keys, so the key is associative-commutative: `A or B` and
 *  `B or A` produce the same key (the proposal's "variant set is what
 *  matters" identity rule). */
export function typeKey(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      return `p:${t.name}`;
    case "id":
      return `id:${t.targetName}`;
    case "enum":
      return `e:${t.name}`;
    case "valueobject":
      return `vo:${t.name}`;
    case "entity":
      return `en:${t.name}`;
    case "array":
      return `arr(${typeKey(t.element)})`;
    case "optional":
      return `opt(${typeKey(t.inner)})`;
    case "genericInstance":
      return `${t.ctor}(${typeKey(t.arg)})`;
    case "union":
      return `union{${t.variants.map(typeKey).sort().join("|")}}`;
    case "none":
      return "none";
    case "action":
    case "slot":
      return "slot";
  }
}

/** Whether a union variant travels as a scalar carrier — `{ type, value }`
 *  on the tagged wire, a one-field `Value` record on .NET / Java — rather
 *  than flattening its own fields beside `type`.  Records are the
 *  aggregate / part / payload / event (`entity`) and value-object variants;
 *  `none` carries nothing; every other variant (primitive, id, enum, array)
 *  wraps a `value`.  A match arm over a scalar variant binds that value. */
export function isScalarVariant(t: TypeIR): boolean {
  return t.kind !== "entity" && t.kind !== "valueobject" && t.kind !== "none";
}

/** The wire discriminator value for a union variant — the per-variant tag
 *  serialized under the `type` field (the cross-backend discriminator, pinned
 *  in P4).  A named carrier (entity / value object / enum / payload) tags by
 *  its declared name; an `id`/primitive variant by a readable stem; `none` by
 *  the literal `"none"`.  Shared by every backend so the tag is identical on
 *  the wire.
 *
 *  Always the DECLARED name: a deployable that holds two declarations of one name
 *  gives one of them another in its code (`src/ir/plan/shared-names.ts`), and
 *  which one follows the order of its `contexts:`.  A stored or sent tag may not. */
export function variantTag(t: TypeIR): string {
  return variantStem(t, declaredStem);
}

/** The same path of names, with those generated code gives: what an instance
 *  name is made of. */
function variantIdent(t: TypeIR): string {
  return variantStem(t, generatedStem);
}

type NamedVariant = Extract<TypeIR, { kind: "entity" | "valueobject" | "enum" | "id" }>;

const declaredStem = (t: NamedVariant): string => {
  if (t.kind === "id") return t.targetName;
  if (t.kind === "entity") return t.declKind === "event" ? declaredEvent(t.name) : t.name;
  return declaredName(t);
};

const generatedStem = (t: NamedVariant): string => {
  if (t.kind === "id") return idTypeName(t);
  return t.kind === "entity" && t.declKind === "event" ? eventIdent(t.name) : t.name;
};

function variantStem(t: TypeIR, stem: (t: NamedVariant) => string): string {
  switch (t.kind) {
    case "entity":
    case "valueobject":
    case "enum":
      return stem(t);
    case "id":
      return `${stem(t)}Id`;
    case "primitive":
      return t.name;
    case "none":
      return "none";
    case "array":
      return `${variantStem(t.element, stem)}List`;
    case "optional":
      return variantStem(t.inner, stem);
    case "genericInstance":
      return `${variantStem(t.arg, stem)}${t.ctor[0]!.toUpperCase()}${t.ctor.slice(1)}`;
    case "union":
      return t.variants.map((v) => variantStem(v, stem)).join("Or");
    case "action":
    case "slot":
      return "slot";
  }
}

/** Flatten any nested `union` variants into the parent (so `A or B?`,
 *  i.e. `A or union[B, none]`, becomes `union[A, B, none]`) and return a
 *  canonical `union` TypeIR.  Does **not** dedupe — duplicate variants are an
 *  authoring error the validator reports (`loom.union-duplicate-variant`), so
 *  they must survive lowering for it to see them.  Variant *order* is
 *  preserved (significant for reading, not for typing). */
export function canonicalUnion(variants: TypeIR[]): TypeIR {
  const flat: TypeIR[] = [];
  for (const v of variants) {
    if (v.kind === "union") flat.push(...v.variants);
    // Inside a union, a `T?` member contributes `T` and `none`: `string or
    // int?` is `union[string, int, none]`.
    else if (v.kind === "optional" && variants.length > 1) flat.push(v.inner, OPTION_NONE);
    else flat.push(v);
  }
  return absenceOf(flat) ?? { kind: "union", variants: flat };
}

/** `T or none` is `T?` — one IR shape for "may be missing"
 *  (D-ABSENCE-MODEL).  Only the binary union canonicalizes: with two or more
 *  present variants the `none` stays a tagged variant. */
function absenceOf(flat: readonly TypeIR[]): TypeIR | undefined {
  if (flat.length !== 2) return undefined;
  const [a, b] = flat as [TypeIR, TypeIR];
  const present = a.kind === "none" ? b : b.kind === "none" ? a : undefined;
  if (!present || present.kind === "none") return undefined;
  return present.kind === "optional" ? present : { kind: "optional", inner: present };
}

/** Deterministic PascalCase name for an anonymous `A or B` union — the stem of
 *  the monomorphized union payload (the union analogue of
 *  `genericInstanceName`).  `Order or Cancel` → `OrderOrCancel`; `int
 *  or string` → `IntOrString`.  Named unions
 *  (`payload Foo = A or B`) keep their author name instead. */
export function unionInstanceName(variants: TypeIR[]): string {
  return variants.map((v) => upperFirst(variantIdent(v))).join("Or");
}

/** Visit every `union` reachable from a type, descending array / optional /
 *  generic-instance wrappers and the variants of nested unions.  The union
 *  analogue of `forEachGenericInstance`; shared by the enrichment collector. */
export function forEachUnion(type: TypeIR, visit: (variants: TypeIR[]) => void): void {
  switch (type.kind) {
    case "union":
      visit(type.variants);
      for (const v of type.variants) forEachUnion(v, visit);
      return;
    case "array":
      forEachUnion(type.element, visit);
      return;
    case "optional":
      forEachUnion(type.inner, visit);
      return;
    case "genericInstance":
      forEachUnion(type.arg, visit);
      return;
    default:
      return;
  }
}

/** If `t` is a top-level `union` (an inline `A or B` return),
 *  return its variants and the monomorphized payload `name`; otherwise null.
 *  The union analogue of `pagedReturn` — every backend's find/response emitter
 *  uses it to recognise a union return and wire the tagged-union DTO.  A
 *  *named*-union reference resolves to an `entity` marker, not a `union`, so it
 *  is handled separately (by payload-name lookup). */
export function unionReturn(t: TypeIR): { variants: TypeIR[]; name: string } | null {
  if (t.kind === "union") return { variants: t.variants, name: unionInstanceName(t.variants) };
  return null;
}
