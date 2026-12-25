import type { PrimitiveName, TypeIR } from "../types/loom-ir.js";
import { isPayloadDeclKind } from "../types/types.js";

// ---------------------------------------------------------------------------
// What each type position takes: for every type, plain and under each wrapper,
// whether an emitter renders it there or which `loom.*` code refuses it.
//
// An emitter that picks text by type builds its table from these facts
// (`src/generator/_type/position.ts`): a cell that renders has to have a
// renderer, a refused one cannot have any.  A new kind or primitive then stops
// `tsc` here first, and next in every table, instead of landing in a default
// branch that writes code which does not compile.
// ---------------------------------------------------------------------------

/** How a type can be wrapped.
 *
 *  Every other way the IR holds a type inside a type is a KIND, with a row of
 *  its own: a union (its arms are positions of their own) and a generic
 *  instance (`X paged`, a provenanced value).  There is no map or set type.
 *  `T[]?` is a list whose column may be null, so it reads the `list` cell; the
 *  grammar has no list of optionals. */
export type TypeWrapper = "plain" | "optional" | "list";

/** What stands inside the wrapper.  An `entity` is two rows, because different
 *  rules refuse them: a payload-family `record`, and a `model` type (an
 *  aggregate, a part, a workflow's state, a projection row). */
export type TypeKey =
  | PrimitiveName
  | Exclude<TypeIR["kind"], "primitive" | "optional" | "array" | "entity">
  | "record"
  | "model";

export type TypeCell = "render" | `loom.${string}`;
export type TypeCells = Readonly<Record<TypeKey, Readonly<Record<TypeWrapper, TypeCell>>>>;

const render = { plain: "render", optional: "render", list: "render" } as const;
const refused = <C extends `loom.${string}`>(code: C) =>
  ({ plain: code, optional: code, list: code }) as const;

/** A field of an aggregate, an entity part or a value object. */
const STORED_FIELD = {
  string: render,
  int: render,
  long: render,
  decimal: render,
  money: render,
  bool: render,
  date: render,
  datetime: render,
  guid: render,
  json: render,
  File: render,
  id: render,
  enum: render,
  valueobject: render,
  bytes: refused("loom.bytes-position"),
  AuditEntry: refused("loom.audit-entry-position"),
  // Expression-only: no declaration can name it.
  duration: refused("loom.linking-error"),
  record: refused("loom.transport-type-position"),
  model: refused("loom.bare-aggregate-in-type"),
  union: refused("loom.union-position"),
  genericInstance: refused("loom.generic-position"),
  none: refused("loom.parse-error"),
  slot: refused("loom.slot-out-of-position"),
  action: refused("loom.action-out-of-position"),
} as const satisfies TypeCells;

const PROP_FLOOR = "loom.frontend-prop-type-unsupported";

/** A type a frontend spells in a component's props or an extern function's
 *  signature: every wire value, and an entity or record as its DTO. */
const CLIENT_TYPE = {
  ...STORED_FIELD,
  record: render,
  model: render,
  bytes: refused(PROP_FLOOR),
  AuditEntry: refused(PROP_FLOOR),
  duration: refused(PROP_FLOOR),
  union: refused(PROP_FLOOR),
  genericInstance: refused(PROP_FLOOR),
  none: refused(PROP_FLOOR),
  slot: refused(PROP_FLOOR),
  action: refused(PROP_FLOOR),
} as const satisfies TypeCells;

/** A `state` field of a page or a store.  A payload record or a union is not a
 *  name the ui can see. */
const UI_STATE = {
  ...CLIENT_TYPE,
  record: refused("loom.linking-error"),
  duration: refused("loom.linking-error"),
  union: refused("loom.linking-error"),
  genericInstance: refused("loom.generic-position"),
  bytes: refused("loom.bytes-position"),
  AuditEntry: refused("loom.audit-entry-position"),
  none: refused("loom.parse-error"),
  slot: refused("loom.slot-out-of-position"),
  action: refused("loom.action-out-of-position"),
} as const satisfies TypeCells;

export const TYPE_POSITIONS = {
  clientType: CLIENT_TYPE,
  uiState: UI_STATE,
  /** A stored field read back from its column. */
  columnRead: STORED_FIELD,
  /** The TypeScript type of a stored field inside a JSON document. */
  documentField: STORED_FIELD,
  /** A value compared with a column of this type, in a query filter. */
  filterOperand: STORED_FIELD,
} as const satisfies Readonly<Record<string, TypeCells>>;

export type TypePosition = keyof typeof TYPE_POSITIONS;

/** The row of a type that is not itself a wrapper. */
export function typeKeyOf(t: Exclude<TypeIR, { kind: "optional" | "array" }>): TypeKey {
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "entity":
      return isPayloadDeclKind(t.declKind) ? "record" : "model";
    case "id":
    case "enum":
    case "valueobject":
    case "union":
    case "genericInstance":
    case "none":
    case "slot":
    case "action":
      return t.kind;
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}
