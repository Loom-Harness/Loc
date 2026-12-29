// The single typing pass's type representation (M-T5.47, design:
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/missions/M-T5.47-single-typing-pass-design.md §D2–D3).
//
// `Ty` is AST-anchored, because the validators, the LSP and go-to-definition
// all need the declaration rather than its name. It carries
// unions, the `option` none, the generic carriers, and one `record` kind whose `shape`
// says what the record IS (aggregate, part, event, payload, workflow,
// projection, principal, resource handle, store). `unknown` is never a
// placeholder standing in for a type: it carries the reason no type exists.
//
// `toTypeIR` is the total projection onto the IR's name-keyed `TypeIR`, the
// only way lowering obtains a type once a construct family has cut over.

import type { AstNode } from "langium";
import type {
  EntityDeclKind,
  GenericCtorName,
  PayloadKind,
  PrimitiveName,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { SCALAR_WIRE_JSON } from "../../util/scalar-wire-json.js";
import { foreignContextOf } from "../foreign-context.js";
import type {
  Aggregate,
  BoundedContext,
  Create,
  EntityPart,
  EnumDecl,
  EventDecl,
  Operation,
  PayloadDecl,
  Projection,
  Resource,
  Store,
  UserBlock,
  ValueObject,
  Workflow,
  WorkflowCreateDecl,
} from "../generated/ast.js";

/** What a `record` type is a record OF. */
export type RecordShape =
  | { of: "aggregate"; ref: Aggregate }
  | { of: "part"; ref: EntityPart }
  | { of: "event"; ref: EventDecl }
  /** `fields` answers the record's field types, for the structural fit
   *  (`isAssignable`); absent on records the runtime builds itself.  `unsent`
   *  names the fields its request may leave out though the record requires
   *  them: the handler applies the command as a merge patch. */
  | {
      of: "payload";
      ref: PayloadDecl;
      fields?: () => Readonly<Record<string, Ty>>;
      unsent?: ReadonlySet<string>;
    }
  | { of: "workflow"; ref: Workflow }
  | { of: "projection"; ref: Projection }
  /** The authentication principal (`currentUser`). `ref` is undefined when the
   *  compilation unit declares no `user { }` block. */
  | { of: "principal"; ref: UserBlock | undefined }
  /** An ambient resource handle (`files`, `jobs`, an api binding). */
  | { of: "resource"; ref: Resource }
  | { of: "store"; ref: Store }
  /** A record as a `test e2e` client receives it over the wire: `ref`'s
   *  members, each read as its JSON value (`money` a fixed-scale string, a
   *  `datetime` an ISO string, an id a uuid string, an enum its value's name). */
  | { of: "wire"; ref: Ty }
  /** A `create` answer: the `{ id }` envelope of the created `ref` (RS-13). */
  | { of: "created"; ref: Aggregate }
  /** An `or`-union result on the wire: the variant's `type` tag beside its
   *  fields, a scalar variant's value as `value` (`ref` is the union). */
  | { of: "tagged"; ref: Ty }
  /** A `test e2e` request body: the record of `ref`'s params, each as the
   *  JSON the client sends. */
  | { of: "request"; ref: Create | Operation | WorkflowCreateDecl }
  /** A fixed record the generated runtime defines rather than the model (an
   *  audit history entry, a list query, a provenance lineage): `name` is its
   *  wire name, `fields` its members. */
  | { of: "fields"; name: string; fields: Readonly<Record<string, Ty>> };

/** Why a node has no type. Every `unknown` names one, so a census can count
 *  them by cause and #3133's gate can refuse the ones that reach codegen. */
export type UnknownCause =
  /** A name resolved to nothing in scope. */
  | "unresolved-name"
  /** The receiver kind has no member of that name. */
  | "unresolved-member"
  /** A type reference did not resolve (unlinked and not found by name). */
  | "unresolved-type"
  /** No typing rule covers this construct (a gap in this pass). */
  | "no-rule"
  /** A lambda typed without a context that gives its parameter a type. */
  | "contextual-lambda"
  /** Operands outside every operator rule (`string * bool`, `money + decimal`). */
  | "ill-typed-operands"
  /** A self- or mutually-recursive binding. */
  | "cycle"
  /** The node sits under a parse error. */
  | "parse-broken"
  /** The name denotes a declaration, not a value: the head of
   *  `Orders.get(…)`, `Order.create(…)`, `Text(…)`, `Sales.Order.byId(…)`.
   *  The chain as a whole has a type; its head name has none. */
  | "not-a-value";

export type Ty =
  /** `precision` / `scale`: a `decimal(p, s)`, which is the `money` primitive in its
   *  own size (`src/util/exact-decimal.ts`).  Two sizes are one type. */
  | { kind: "primitive"; name: PrimitiveName; precision?: number; scale?: number }
  | { kind: "id"; target: Aggregate | EntityPart | Workflow | Projection | undefined; name: string }
  /** `candidates` (two or more) marks a bare enum value several enums at the
   *  same level declare: AMBIGUOUS until an expected type picks one (`ref` is
   *  then only the first candidate). Lowering keeps the ambiguity until a use
   *  site's expected type resolves it; unmigrated validators read it as
   *  `unknown`, as they always have. */
  | { kind: "enum"; ref: EnumDecl | undefined; name: string; candidates?: EnumDecl[] }
  | { kind: "valueobject"; ref: ValueObject | undefined; name: string }
  | { kind: "record"; shape: RecordShape }
  /** `pagedMeta`: the row array an AUTO-paged read binds (`QueryView { of:
   *  Api.Order.all, data: rows => … }` over the paged-by-default `all`). The
   *  walker unwraps the envelope to its rows and re-roots the page metadata
   *  (`rows.total`) onto it, so those members are legal on exactly this array. */
  | { kind: "array"; element: Ty; pagedMeta?: true }
  | { kind: "optional"; inner: Ty }
  | { kind: "union"; variants: Ty[] }
  | { kind: "none" }
  | { kind: "generic"; ctor: GenericCtorName; arg: Ty }
  | { kind: "slot" }
  | { kind: "action"; arg?: Ty }
  | { kind: "any" }
  | { kind: "never" }
  | { kind: "unknown"; cause: UnknownCause };

export const Ty = {
  prim: (name: PrimitiveName): Ty => ({ kind: "primitive", name }),
  array: (element: Ty): Ty => ({ kind: "array", element }),
  opt: (inner: Ty): Ty => ({ kind: "optional", inner }),
  record: (shape: RecordShape): Ty => ({ kind: "record", shape }),
  unknown: (cause: UnknownCause): Ty => ({ kind: "unknown", cause }),
  never: { kind: "never" } as Ty,
  none: { kind: "none" } as Ty,
  /** A union, flattened (nested unions fold into the parent) and NOT deduped —
   *  duplicate variants are an authoring error a validator reports, so they
   *  must survive (the IR's `canonicalUnion` rule). */
  union: (variants: Ty[]): Ty => {
    const flat: Ty[] = [];
    for (const v of variants) {
      if (v.kind === "union") flat.push(...v.variants);
      else if (v.kind === "optional" && variants.length > 1) flat.push(v.inner, Ty.none);
      else flat.push(v);
    }
    // `T or none` is `T?` (D-ABSENCE-MODEL), as in the IR's `canonicalUnion`.
    if (flat.length === 2) {
      const [a, b] = flat as [Ty, Ty];
      const present = a.kind === "none" ? b : b.kind === "none" ? a : undefined;
      if (present && present.kind !== "none")
        return present.kind === "optional" ? present : { kind: "optional", inner: present };
    }
    return { kind: "union", variants: flat };
  },
};

/** A contained part of an aggregate. */
export const isPartTy = (t: Ty): boolean => t.kind === "record" && t.shape.of === "part";

export function isPrim(t: Ty, ...names: PrimitiveName[]): boolean {
  return t.kind === "primitive" && (names.length === 0 || names.includes(t.name));
}

/** The `Paged<T>` envelope's page metadata (the IR's `PAGED_META_MEMBERS`,
 *  which the language layer cannot import). */
export const PAGED_META: ReadonlySet<string> = new Set(["page", "pageSize", "total", "totalPages"]);

/** The name a record shape carries in the IR's `entity{name}` marker. */
const PRINCIPAL_SHAPE_NAME = "__User__";
const RESOURCE_HANDLE_SHAPE_NAME = "__ResourceHandle";

function recordName(shape: RecordShape): string {
  switch (shape.of) {
    case "principal":
      return PRINCIPAL_SHAPE_NAME;
    case "resource":
      return RESOURCE_HANDLE_SHAPE_NAME;
    case "wire":
      if (shape.ref.kind === "record") return recordName(shape.ref.shape);
      return shape.ref.kind === "valueobject" ? shape.ref.name : "__Wire__";
    case "created":
      return `${shape.ref.name}Created`;
    case "tagged":
      return "__Tagged__";
    case "request":
      return "__Request__";
    case "fields":
      return shape.name;
    default:
      return shape.ref.name;
  }
}

/** The declaration kind a record shape carries in the IR's `entity` marker. */
function recordDeclKind(shape: RecordShape): EntityDeclKind {
  switch (shape.of) {
    case "aggregate":
    case "part":
    case "workflow":
    case "projection":
    case "principal":
      return shape.of;
    case "event":
      return "event";
    case "payload":
      return shape.ref.kind as PayloadKind;
    case "wire":
      return shape.ref.kind === "record" ? recordDeclKind(shape.ref.shape) : "synthetic";
    case "resource":
    case "store":
    case "created":
    case "tagged":
    case "request":
    case "fields":
      return "synthetic";
  }
}

/** `t` as a `test e2e` client holds it: the JSON value the backend sends.
 *  A scalar is its wire kind (`SCALAR_WIRE_JSON`): a JSON string for `money`,
 *  the calendar / instant types and `guid`; a JSON number keeps its numeric
 *  type.  An id is its uuid string; an enum keeps its type, so a body writes
 *  its values by name as every other body does; a record or value object is viewed member by member (`{ of: "wire" }`). */
export function wireOf(t: Ty): Ty {
  switch (t.kind) {
    case "primitive": {
      if (t.name === "duration" || t.name === "AuditEntry") return t;
      // A test reads and writes a `long` as the integer it is; the emitted suite
      // spells it as the wire's digits (`src/system/e2e-long.ts`).
      if (t.name === "long") return t;
      return SCALAR_WIRE_JSON[t.name] === "string" ? Ty.prim("string") : t;
    }
    case "id":
      return Ty.prim("string");
    case "valueobject":
      return Ty.record({ of: "wire", ref: t });
    case "record":
      return t.shape.of === "wire" ? t : Ty.record({ of: "wire", ref: t });
    case "array":
      return { ...t, element: wireOf(t.element) };
    case "optional":
      return Ty.opt(wireOf(t.inner));
    case "union":
      return { kind: "union", variants: t.variants.map(wireOf) };
    case "generic":
      return { ...t, arg: wireOf(t.arg) };
    default:
      return t;
  }
}

// ---------------------------------------------------------------------------
// The projection onto TypeIR (design §D3) — total, no lookups.
// ---------------------------------------------------------------------------

/** The declaration a record type names, where its shape is one a model declares. */
function declaredRecord(shape: RecordShape): AstNode | undefined {
  switch (shape.of) {
    case "aggregate":
    case "part":
    case "event":
    case "payload":
    case "workflow":
    case "projection":
      return shape.ref;
    default:
      return undefined;
  }
}

/** `unknown` projects to `primitive string`: a placeholder only a refused
 *  model carries — lowering records every read of one, and
 *  `loom.unresolved-type` refuses the model (`lower-expr.ts` `passType`).  A
 *  declaration of another context than `here` carries that context. */
export function toTypeIR(t: Ty, here?: BoundedContext): TypeIR {
  switch (t.kind) {
    case "primitive":
      return t.precision === undefined
        ? { kind: "primitive", name: t.name }
        : { kind: "primitive", name: t.name, precision: t.precision, scale: t.scale };
    case "id":
      return { kind: "id", targetName: t.name, ...foreignContextOf(t.target, here) };
    case "enum":
      return { kind: "enum", name: t.name, ...foreignContextOf(t.ref, here) };
    case "valueobject":
      return { kind: "valueobject", name: t.name, ...foreignContextOf(t.ref, here) };
    case "record":
      // The IR has no wire view: a wire record projects to the record it views.
      if (t.shape.of === "wire") return toTypeIR(t.shape.ref, here);
      return {
        kind: "entity",
        name: recordName(t.shape),
        declKind: recordDeclKind(t.shape),
        ...foreignContextOf(declaredRecord(t.shape), here),
      };
    case "array":
      return { kind: "array", element: toTypeIR(t.element, here) };
    case "optional":
      return { kind: "optional", inner: toTypeIR(t.inner, here) };
    case "union":
      return { kind: "union", variants: t.variants.map((v) => toTypeIR(v, here)) };
    case "none":
      return { kind: "none" };
    case "generic":
      return { kind: "genericInstance", ctor: t.ctor, arg: toTypeIR(t.arg, here) };
    case "slot":
      return { kind: "slot" };
    case "action":
      return t.arg ? { kind: "action", arg: toTypeIR(t.arg, here) } : { kind: "action" };
    case "any":
    case "never":
    case "unknown":
      return { kind: "primitive", name: "string" };
    default: {
      const _exhaustive: never = t;
      return _exhaustive;
    }
  }
}

/** A compact, comparable key for a type — the differential's (and #3125's)
 *  shared key space. Records key as `rec:<name>` whatever their shape (the IR
 *  cannot tell them apart). */
export function tyKey(t: Ty): string {
  switch (t.kind) {
    case "primitive":
      return `p:${t.name}`;
    case "id":
      return `id:${t.name}`;
    case "enum":
      return `enum:${t.name}`;
    case "valueobject":
      return `vo:${t.name}`;
    case "record":
      return `rec:${recordName(t.shape)}`;
    case "array":
      return `[${tyKey(t.element)}]`;
    case "optional":
      return `${tyKey(t.inner)}?`;
    case "union":
      return `union(${t.variants.map(tyKey).join("|")})`;
    case "generic":
      return `${t.ctor}<${tyKey(t.arg)}>`;
    case "action":
      return t.arg ? `action(${tyKey(t.arg)})` : "action";
    case "none":
    case "slot":
    case "any":
    case "never":
      return t.kind;
    case "unknown":
      return "unknown";
    default: {
      const _exhaustive: never = t;
      return _exhaustive;
    }
  }
}

/** The declaration behind a value `with { … }` can copy: a value object, or a payload
 *  record that is no union.  Both are values: equal fields make an equal value. */
export function changeableDecl(type: Ty): ValueObject | PayloadDecl | undefined {
  if (type.kind === "valueobject") return type.ref;
  if (type.kind !== "record" || type.shape.of !== "payload") return undefined;
  return type.shape.ref.variants.length === 0 ? type.shape.ref : undefined;
}
