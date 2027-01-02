// Transitive reachable-type collection over the IR's structural types.
//
// Several schema/DTO emitters (the React per-aggregate api module, the
// Hono route + workflow schema blocks) emit a named schema for each value
// object and enum they reference — `<Vo>Schema`, `<Enum>Schema`.  A value
// object's schema is itself `z.object({ <field>: <fieldType>Schema, … })`,
// so it references the schema of EACH field's type.  An emitter that
// collected only the types named directly on the aggregate / workflow
// surface — but not the types reached THROUGH a value object's fields —
// would emit a `<Vo>Schema` whose body references an undeclared
// `<Enum>Schema` (e.g. `Address.country: Country` pulling in `Country`),
// which the bundler rejects with "CountrySchema is not defined".
//
// `collectReachableTypes` walks the seed types and, for every value object
// it reaches, descends into that VO's own field types — the transitive
// closure that matches what the emitted `<Vo>Schema` bodies reference.
// Pure IR traversal: consumed downward by the generators, no back-edge.

import type { EnumIR, ExprIR, FieldIR, TypeIR, ValueObjectIR } from "../types/loom-ir.js";

/** The enum and value-object declarations a bounded context resolves a type
 *  name against: its own, and the ones its sibling contexts declare.  A
 *  `BoundedContextIR` is one; an emitter that holds only a context's type
 *  scope passes that. */
export interface TypeScope<
  E extends ScopeEnum = EnumIR,
  V extends ScopeValueObject = ValueObjectIR,
> {
  readonly enums: readonly E[];
  readonly valueObjects: readonly V[];
  readonly foreignTypes?: readonly {
    readonly enums: readonly E[];
    readonly valueObjects: readonly V[];
  }[];
  /** Its declared payloads, as the Frontend Contract carries them; one with
   *  `variants` is a union of them. */
  readonly records?: readonly ScopePayload[];
}

/** What a type-scope lookup reads off a payload declaration. */
export interface ScopePayload {
  readonly name: string;
  readonly kind?: string;
  readonly fields: readonly ScopeField[];
  readonly variants?: readonly TypeIR[];
}

/** The `payload` declaration `t` names in `scope`, its optional wrapper peeled. */
function payloadOf(t: TypeIR, scope: Pick<TypeScope, "records">): ScopePayload | undefined {
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind !== "entity" || inner.declKind !== "payload") return undefined;
  return scope.records?.find((p) => p.name === inner.name && p.kind === "payload");
}

/** The variants of the union `t` is, by name or written out. */
export function unionVariantsOf(
  t: TypeIR,
  scope: Pick<TypeScope, "records">,
): readonly TypeIR[] | undefined {
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind === "union") return inner.variants;
  const variants = payloadOf(t, scope)?.variants;
  return variants && variants.length > 0 ? variants : undefined;
}

/** The fields variant `v` carries beside its `type` tag on the wire: a record's
 *  own, a scalar's `value`, none of `none`. */
export function variantFields(v: TypeIR, scope: AnyTypeScope): readonly ScopeField[] {
  if (v.kind === "none") return [];
  if (v.kind === "valueobject") return findValueObjectInScope(scope, v.name)?.fields ?? [];
  if (v.kind === "entity") return payloadOf(v, scope)?.fields ?? [];
  return [{ name: "value", type: v }];
}

/** The types `t` holds: the fields of the payload record, or of each variant of
 *  the union, it is. */
export function heldTypes(t: TypeIR, scope: AnyTypeScope): readonly TypeIR[] {
  const variants = unionVariantsOf(t, scope);
  const fields = variants
    ? variants.flatMap((v) => variantFields(v, scope))
    : (payloadOf(t, scope)?.fields ?? []);
  return fields.map((f) => f.type);
}

/** The value objects of other contexts that `scope`'s references reach, one per
 *  name its own do not shadow. */
export function foreignValueObjects<V extends ScopeValueObject>(
  scope: Pick<TypeScope<ScopeEnum, V>, "valueObjects" | "foreignTypes">,
): readonly V[] {
  return unshadowed(scope.foreignTypes?.flatMap((f) => f.valueObjects) ?? [], scope.valueObjects);
}

/** The enum twin of {@link foreignValueObjects}. */
export function foreignEnums<E extends ScopeEnum>(
  scope: Pick<TypeScope<E, ScopeValueObject>, "enums" | "foreignTypes">,
): readonly E[] {
  return unshadowed(scope.foreignTypes?.flatMap((f) => f.enums) ?? [], scope.enums);
}

function unshadowed<D extends { readonly name: string }>(
  foreign: readonly D[],
  own: readonly D[],
): readonly D[] {
  const seen = new Set(own.map((d) => d.name));
  return foreign.filter((d) => !seen.has(d.name) && seen.add(d.name));
}

/** A type scope whose declarations carry only what a lookup reads. */
export type AnyTypeScope = TypeScope<ScopeEnum, ScopeValueObject>;

/** What a type-scope lookup reads off an enum declaration. */
export interface ScopeEnum {
  readonly name: string;
  readonly values: readonly string[];
}

/** What a type-scope lookup reads off a value-object declaration. */
export interface ScopeValueObject {
  readonly name: string;
  readonly fields: readonly ScopeField[];
}

/** A value-object field, as a form seeds and renders it. */
export interface ScopeField {
  readonly name: string;
  readonly type: TypeIR;
  readonly optional?: boolean;
  readonly default?: ExprIR;
  /** A `secret` member as a frontend sees it: sent, and in no answer. */
  readonly writeOnly?: true;
}

/**
 * The value-object DECLARATIONS an emitter for this context may have to
 * materialise: the context's own (root shared-kernel VOs already folded in at
 * enrichment) plus the ones declared in sibling contexts of the same system.
 *
 * A cross-context reference — `aggregate Payment { paid: Money }` in context
 * Beta against `valueObject Money` in context Alpha — is legal and lowers to
 * `{ kind: "valueobject", name: "Money" }` like any other, but the declaration
 * never enters Beta's `valueObjects`.  An emitter that resolved "which VOs does
 * this file declare" against `ctx.valueObjects` alone therefore emitted a file
 * REFERENCING `MoneyResponse` / `MoneySchema` and DECLARING nothing — an
 * undefined type at the target compiler.
 *
 * This is a POOL, not an emission list: callers still pass it through
 * `collectReachableTypes` and keep only what the aggregate's own wire surface
 * actually reaches, so an unreferenced sibling VO is never emitted.  Own names
 * shadow (`foreignValueObjects`).
 */
export function valueObjectPool<V extends ScopeValueObject>(
  ctx: TypeScope<ScopeEnum, V>,
): ReadonlyArray<V> {
  const siblings = foreignValueObjects(ctx);
  return siblings.length > 0 ? [...ctx.valueObjects, ...siblings] : ctx.valueObjects;
}

/** Order a value-object list so that a VO always appears AFTER every VO its
 *  own fields reference — a dependency (topological) order.
 *
 *  Emitters that declare VO schemas as `const` bindings need this: a
 *  `const OuterSchema = z.object({ a: CodeSchema })` placed before
 *  `const CodeSchema = …` is a temporal-dead-zone reference, which TypeScript
 *  rejects (TS2448 / TS2454) and the bundle would throw on at load.  Emitting
 *  in POOL order was fine only while every VO happened to precede its
 *  dependents; a root-level (shared-kernel) VO referenced by a context-local
 *  one inverts exactly that, because context-local VOs come first in the pool.
 *
 *  Stable: ties keep their incoming relative order, so an already-correct list
 *  is returned unchanged (byte-identical output for every model that worked
 *  before).  A reference cycle cannot hang the walk — a VO already on the
 *  stack is skipped, leaving the cycle in its incoming order, which is the
 *  best any linear emission can do (the validator owns cycle rejection). */
export function orderValueObjectsByDependency<V extends ScopeValueObject>(
  vos: ReadonlyArray<V>,
): V[] {
  const byName = new Map(vos.map((v) => [v.name, v]));
  const out: V[] = [];
  const done = new Set<string>();
  const onStack = new Set<string>();

  const depNames = (vo: V): string[] => {
    const names: string[] = [];
    const walk = (t: TypeIR): void => {
      if (t.kind === "valueobject") names.push(t.name);
      else if (t.kind === "array") walk(t.element);
      else if (t.kind === "optional") walk(t.inner);
    };
    for (const f of vo.fields) walk(f.type);
    return names;
  };

  const visit = (vo: V): void => {
    if (done.has(vo.name) || onStack.has(vo.name)) return;
    onStack.add(vo.name);
    for (const d of depNames(vo)) {
      const dep = byName.get(d);
      if (dep) visit(dep);
    }
    onStack.delete(vo.name);
    done.add(vo.name);
    out.push(vo);
  };

  for (const vo of vos) visit(vo);
  return out;
}

/** Every enum name in scope for a context: its own, plus those declared in
 *  sibling contexts of the same system (`BoundedContextIR.foreignTypes`).  The
 *  enum twin of `valueObjectPool`, and the resolution an emitter must use when
 *  it MATERIALISES an enum it merely references — a route file's
 *  `const <E>Schema = z.enum([...])`, a migration's `CHECK (<col> IN (...))`.
 *  Own names shadow (`foreignEnums`). */
export function enumPool<E extends ScopeEnum>(
  ctx: TypeScope<E, ScopeValueObject>,
): ReadonlyArray<E> {
  const siblings = foreignEnums(ctx);
  return siblings.length > 0 ? [...ctx.enums, ...siblings] : ctx.enums;
}

/** `valueObjectPool` as the `name → fields` map the flattening emitters want
 *  (JPA / EF column names, request→domain constructors, projection state).
 *  Their `undefined` branch is silent too: EF emits `OwnsOne<Money>(x => x.Paid,
 *  o => { })` with no column names, and Java emits `new Money()` against a
 *  two-arg record. */
export function valueObjectFieldLookup(ctx: TypeScope): ReadonlyMap<string, readonly FieldIR[]> {
  return new Map(valueObjectPool(ctx).map((v) => [v.name, v.fields] as const));
}

/** Resolve one `valueobject` name against `valueObjectPool` — the lookup every
 *  emitter that asks "is this field type a value object, and what are its
 *  fields?" should use.  `ctx.valueObjects.find(...)` alone silently answers
 *  "no" for a cross-context VO, and each caller's `undefined` branch is a
 *  DEGRADED fallback (a single text input for a whole money object, a
 *  `String(value)` page-object fill), not an error — so the miss is invisible
 *  until the generated project is run. */
export function findValueObjectInScope<V extends ScopeValueObject>(
  ctx: TypeScope<ScopeEnum, V>,
  name: string,
): V | undefined {
  return (
    ctx.valueObjects.find((v) => v.name === name) ??
    foreignValueObjects(ctx).find((v) => v.name === name)
  );
}

export interface ReachableTypes {
  /** Names of every value object reachable from the seeds (directly or
   *  through another value object's fields). */
  valueObjects: Set<string>;
  /** Names of every enum reachable from the seeds (directly or through a
   *  value object's fields). */
  enums: Set<string>;
}

export function collectReachableTypes(
  seeds: Iterable<TypeIR>,
  valueObjects: ReadonlyArray<ScopeValueObject>,
): ReachableTypes {
  const voByName = new Map(valueObjects.map((v) => [v.name, v]));
  const vos = new Set<string>();
  const enums = new Set<string>();
  // Value objects whose own fields we still have to descend into.
  const pending: string[] = [];

  const visit = (t: TypeIR): void => {
    if (t.kind === "valueobject") {
      if (!vos.has(t.name)) {
        vos.add(t.name);
        pending.push(t.name);
      }
    } else if (t.kind === "enum") {
      enums.add(t.name);
    } else if (t.kind === "array") {
      visit(t.element);
    } else if (t.kind === "optional") {
      visit(t.inner);
    }
  };

  for (const t of seeds) visit(t);
  // Closure: a reached VO's emitted schema references the schema of each
  // of its fields, so those field types are themselves reachable.
  while (pending.length > 0) {
    const vo = voByName.get(pending.pop()!);
    if (!vo) continue;
    for (const f of vo.fields) visit(f.type);
  }

  return { valueObjects: vos, enums };
}
