// The type relations the validators judge with — equality, assignability,
// comparability, the ternary join — and the one printer for a type in a
// diagnostic. They are defined here, over the single pass's `Ty`, and nowhere
// else: a second copy over a second type vocabulary is how a union came to be
// judged as its first variant.

import { type AstNode, AstUtils } from "langium";
import type { PrimitiveName } from "../../ir/types/loom-ir.js";
import { exactDecimalText } from "../../util/exact-decimal.js";
import { instanceRecordName } from "../../util/instance-record.js";
import { isBoundedContext } from "../generated/ast.js";
import { type RecordShape, type Ty, tyKey } from "./ty.js";

/** `none` is the unit variant only an `option` builds, so a two-variant union
 *  carrying it prints the way it was written. */
function optionArg(t: Ty & { kind: "union" }): Ty | undefined {
  if (t.variants.length !== 2) return undefined;
  const [a, b] = t.variants as [Ty, Ty];
  if (b.kind === "none" && a.kind !== "none") return a;
  if (a.kind === "none" && b.kind !== "none") return b;
  return undefined;
}

/** `t` as a diagnostic prints it.  `beside` is the other type of the same sentence: where
 *  two declarations of one name would print alike, each is named with its context
 *  (`Shelf.Org id` and `Directory.Org id`). */
export function typeToString(t: Ty, beside?: Ty): string {
  const plain = print(t, (_, name) => name);
  if (beside === undefined) return plain;
  const other = print(beside, (_, name) => name);
  // `Org id` beside `Org id?` reads as a missing value, though the orgs differ too.
  const bare = (text: string) => text.replace(/\?$/, "");
  if (bare(plain) !== bare(other)) return plain;
  // A name that did not resolve has no context to print, so it tells nothing apart.
  let resolved = true;
  const inContext: NameOf = (decl, name) => {
    resolved &&= decl !== undefined;
    const home = AstUtils.getContainerOfType(decl, isBoundedContext)?.name;
    return home === undefined ? name : `${home}.${name}`;
  };
  const [own, its] = [print(t, inContext), print(beside, inContext)];
  return resolved && bare(own) !== bare(its) ? own : plain;
}

type NameOf = (decl: AstNode | undefined, name: string) => string;

function print(t: Ty, named: NameOf): string {
  const part = (x: Ty): string => print(x, named);
  return ((): string => {
    switch (t.kind) {
      case "primitive":
        return t.name === "money" ? exactDecimalText(t) : t.name;
      case "id":
        return `${named(t.target, t.name)} id`;
      case "enum":
      case "valueobject":
        return named(t.ref, t.name);
      case "record":
        switch (t.shape.of) {
          case "principal":
            return "currentUser";
          case "wire":
          case "tagged":
            return part(t.shape.ref);
          case "created":
            return `{ id } of ${named(t.shape.ref, t.shape.ref.name)}`;
          case "request":
            return "request body";
          case "fields":
            return t.shape.name;
          default:
            return named(t.shape.ref, t.shape.ref.name);
        }
      case "array":
        return `${part(t.element)}[]`;
      case "optional":
        // The type of the `null` literal.
        return t.inner.kind === "never" ? "null" : `${part(t.inner)}?`;
      case "union": {
        const arg = optionArg(t);
        return arg ? `${part(arg)} option` : t.variants.map(part).join(" or ");
      }
      case "generic":
        return `${part(t.arg)} ${t.ctor}`;
      case "action":
        return t.arg ? `action(${part(t.arg)})` : "action";
      case "none":
      case "slot":
      case "any":
      case "never":
      case "unknown":
        return t.kind;
      default: {
        const _exhaustive: never = t;
        return _exhaustive;
      }
    }
  })();
}

/** The declaration a nominal type names, when it resolved. Two unresolved
 *  names compare by spelling. */
function sameDecl(a: object | undefined, b: object | undefined, an: string, bn: string): boolean {
  return a !== undefined && b !== undefined ? a === b : an === bn;
}

/** Structural identity. Sensitivity is a flow property `isAssignable` layers
 *  on top, not part of identity; `any` is equal to everything. */
export function typesEqual(a: Ty, b: Ty): boolean {
  if (a.kind === "any" || b.kind === "any") return true;
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "primitive":
      return a.name === (b as typeof a).name;
    case "id": {
      const o = b as typeof a;
      return sameDecl(a.target, o.target, a.name, o.name);
    }
    case "enum":
    case "valueobject": {
      const o = b as typeof a;
      return sameDecl(a.ref, o.ref, a.name, o.name);
    }
    case "record": {
      const o = (b as typeof a).shape;
      if (a.shape.of === "fields" || o.of === "fields")
        return a.shape.of === o.of && recordFieldsName(a.shape) === recordFieldsName(o);
      // A command with fields its request may leave out is not the whole command.
      if ((unsentOf(a.shape) === undefined) !== (unsentOf(o) === undefined)) return false;
      return a.shape.of === o.of && a.shape.ref === o.ref;
    }
    case "array":
      return typesEqual(a.element, (b as typeof a).element);
    case "optional":
      return typesEqual(a.inner, (b as typeof a).inner);
    case "generic": {
      const o = b as typeof a;
      return a.ctor === o.ctor && typesEqual(a.arg, o.arg);
    }
    case "union": {
      // Identity is the variant SET (`A or B` is `B or A`).
      const keys = (u: typeof a) => [...new Set(u.variants.map(tyKey))].sort().join("|");
      return keys(a) === keys(b as typeof a);
    }
    case "action":
    case "none":
    case "slot":
    case "never":
    case "unknown":
      return true;
    default: {
      const _exhaustive: never = a;
      return _exhaustive;
    }
  }
}

/** An aggregate or entity part crossing a transport boundary takes its wire
 *  shape: the synthesized `response <Name>Response` record of its API read
 *  fields (D4, handle in process, wire at the boundary). A read handler declared
 *  `: OrderResponse` returns the loaded `Order`; the transport projects it,
 *  element-wise through `[]` and `?` (`Order[]` → `OrderResponse[]`). */
function isWireProjection(value: Ty, target: Ty): boolean {
  if (value.kind === "array" && target.kind === "array")
    return isWireProjection(value.element, target.element);
  if (value.kind === "optional" && target.kind === "optional")
    return isWireProjection(value.inner, target.inner);
  if (value.kind === "record" && target.kind === "optional")
    return isWireProjection(value, target.inner);
  if (value.kind !== "record" || target.kind !== "record") return false;
  if (target.shape.of !== "payload") return false;
  const p = target.shape.ref;
  if (p.kind !== "response") return false;
  // A workflow instance (`W.instance(k)`) fits its `<W>Instance` record.
  if (value.shape.of === "workflow") return p.name === instanceRecordName(value.shape.ref.name);
  if (value.shape.of !== "aggregate" && value.shape.of !== "part") return false;
  return p.name === `${value.shape.ref.name}Response`;
}

/** An enum value several enums declare (`candidates`) fits whichever of them
 *  the context names. */
function enumCandidateFits(value: Ty, target: Ty): boolean {
  if (value.kind !== "enum" || target.kind !== "enum" || !value.candidates) return false;
  return target.ref !== undefined && value.candidates.includes(target.ref);
}

/** `guid` and `string` are a compatible pair for comparison / assignment. A
 *  guid is a string-shaped scalar (its literals are string literals), and
 *  Loom's own tenancy infrastructure bridges the two: `tenantOwned` stamps a
 *  `guid` `currentUser.<claim>` into a `string tenantId` column and filters
 *  `this.tenantId == currentUser.<claim>`. */
function guidStringBridge(a: PrimitiveName, b: PrimitiveName): boolean {
  return (a === "guid" && b === "string") || (a === "string" && b === "guid");
}

/** Does a value of type `value` fit a slot of type `target`?
 *
 *  - the `null` literal (`never` / `never?`) fits any `T?`, and a bare `T`
 *    that fits the inner type wraps into it; a `T?` value fits a `U?` slot
 *    only when its own inner type fits (`int? := string?` stays an error);
 *  - numeric widening `int → long → decimal`, the guid/string bridge;
 *  - the empty list literal (`never[]`) fits any list;
 *  - an aggregate or part fits its `<Name>Response` wire record;
 *  - a payload-family record fits another with exactly the same fields
 *    (`recordFits`);
 *  - a union value fits only when EVERY variant does — a value that may be
 *    `NotFound` does not fit an `Order` slot; a union slot takes a value that
 *    fits one of its variants. `none` is a variant like any other: `null` is
 *    not an `option`'s absent case. */
export function isAssignable(value: Ty, target: Ty): boolean {
  return fits(value, target, new Set());
}

/** Exact structural fit between two payload-family records: the same field
 *  names, each value field assignable to the slot's (arrays element-wise).  A
 *  named union (`payload U = A or B`) has no fields and keeps its identity.
 *  `seen` cuts the walk on records that name each other. */
function recordFits(value: Ty, target: Ty, seen: Set<string>): boolean {
  if (value.kind === "array" && target.kind === "array")
    return recordFits(value.element, target.element, seen);
  if (value.kind !== "record" || target.kind !== "record") return false;
  const v = value.shape;
  const t = target.shape;
  if (v.of !== "payload" || t.of !== "payload" || !v.fields || !t.fields) return false;
  if (v.ref.variants.length > 0 || t.ref.variants.length > 0) return false;
  const pair = `${v.ref.name}>${t.ref.name}`;
  if (seen.has(pair)) return true;
  seen.add(pair);
  const have = v.fields();
  const want = t.fields();
  const names = Object.keys(want);
  return (
    names.length === Object.keys(have).length &&
    names.every((n) => {
      const h = have[n];
      return h !== undefined && fits(h, want[n] as Ty, seen);
    })
  );
}

function fits(value: Ty, target: Ty, seen: Set<string>): boolean {
  if (typesEqual(value, target)) return true;
  if (value.kind === "any" || target.kind === "any") return true;
  if (enumCandidateFits(value, target)) return true;
  if (isWireProjection(value, target)) return true;
  if (value.kind === "union") return value.variants.every((v) => fits(v, target, seen));
  // A union slot stays nominal: the wire `type` tag is the variant's name.
  if (target.kind === "union") return target.variants.some((v) => nominallyFits(value, v));
  if (recordFits(value, target, seen)) return true;
  if (target.kind === "optional") {
    return (
      value.kind === "never" ||
      fits(value, target.inner, seen) ||
      (value.kind === "optional" &&
        (value.inner.kind === "never" || fits(value.inner, target.inner, seen)))
    );
  }
  if (value.kind === "array" && target.kind === "array" && value.element.kind === "never")
    return true;
  if (value.kind === "primitive" && target.kind === "primitive") {
    if (value.name === "int" && (target.name === "long" || target.name === "decimal")) return true;
    if (value.name === "long" && target.name === "decimal") return true;
    if (guidStringBridge(value.name, target.name)) return true;
  }
  return false;
}

/** May `a` and `b` meet in `== != < <= > >=`? The same primitive; two numerics
 *  in the `int / long / decimal` chain (money is closed: only with money); the
 *  same enum, `X id` or value object; `T?` against `T`; the `null` literal
 *  against anything; a union against what one of its variants compares with. */
export function comparable(a: Ty, b: Ty): boolean {
  if (a.kind === "any" || b.kind === "any") return true;
  if (a.kind === "never" || b.kind === "never") return true;
  if (typesEqual(a, b)) return true;
  if (enumCandidateFits(a, b) || enumCandidateFits(b, a)) return true;
  if (a.kind === "primitive" && b.kind === "primitive") {
    const numeric = (n: PrimitiveName) => n === "int" || n === "long" || n === "decimal";
    if (numeric(a.name) && numeric(b.name)) return true;
    if (guidStringBridge(a.name, b.name)) return true;
  }
  if (a.kind === "optional") return comparable(a.inner, b);
  if (b.kind === "optional") return comparable(a, b.inner);
  if (a.kind === "union") return a.variants.some((v) => comparable(v, b));
  if (b.kind === "union") return b.variants.some((v) => comparable(a, v));
  return false;
}

/** The type a ternary `cond ? a : b` produces: the more general branch when one
 *  fits the other (`int`/`long` ⇒ `long`, `T`/`T?` ⇒ `T?`), `T?` when one
 *  branch is the `null` literal, else `undefined` — the branches share no
 *  supertype and the ternary validator reports it. */
export function ternaryJoin(a: Ty, b: Ty): Ty | undefined {
  if (a.kind === "unknown") return a;
  if (b.kind === "unknown") return b;
  if (isAssignable(a, b)) return b;
  if (isAssignable(b, a)) return a;
  const isNullish = (t: Ty): boolean =>
    t.kind === "never" || (t.kind === "optional" && t.inner.kind === "never");
  const opt = (t: Ty): Ty => (t.kind === "optional" ? t : { kind: "optional", inner: t });
  if (isNullish(a)) return opt(b);
  if (isNullish(b)) return opt(a);
  return undefined;
}

/** `isAssignable` without the structural record fit. */
function nominallyFits(value: Ty, target: Ty): boolean {
  if (value.kind === "record" && target.kind === "record" && target.shape.of === "payload")
    return typesEqual(value, target) || isWireProjection(value, target);
  return isAssignable(value, target);
}

function unsentOf(shape: RecordShape): ReadonlySet<string> | undefined {
  return shape.of === "payload" ? shape.unsent : undefined;
}

/** The wire name of a fixed-fields record (the runtime defines one per name). */
function recordFieldsName(shape: RecordShape): string | undefined {
  return shape.of === "fields" ? shape.name : undefined;
}
