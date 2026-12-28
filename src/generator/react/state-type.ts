// ---------------------------------------------------------------------------
// The TypeScript type of a `state` cell, for a page's `useState` and a store's
// interface.
//
// A live design pack's cell is spelled as the client spells the same type in a
// component's props (`StateTypes`).  A frozen pack keeps the table it was
// frozen with (`stateType`).
// ---------------------------------------------------------------------------

import type { ExprIR, StateFieldIR, TypeIR } from "../../ir/types/loom-ir.js";
import {
  type AggregateNames,
  componentPropTsType,
  type PropValueObject,
  takeMoneyPropImport,
} from "../_frontend/component-prop-type.js";
import { isBuiltinFrozenPack } from "../_packs/pack-defects.js";
import { type PositionTable, renderAt } from "../_type/position.js";
import type { WalkContext } from "../_walker/walker-core.js";

/** A cell may hold `null` as well: an optional one initialised `= null`, and a
 *  file input that was cleared. */
export const ABSENT = " | null | undefined";

/** The cell and payload types of one page, component or store file on a live
 *  pack, and the imports they need. */
export class StateTypes {
  readonly dtos = new Map<string, string>();
  private usesDecimal = false;

  constructor(
    private readonly aggregates: AggregateNames,
    private readonly valueObjects: ReadonlyMap<string, PropValueObject>,
  ) {}

  /** The type of a value a cell or an action's payload holds. */
  value(t: TypeIR): string {
    // `unknown` admits nothing yet by itself.
    if (t.kind === "optional" && isJson(t.inner)) return "unknown";
    const out = componentPropTsType(t, this.aggregates, this.dtos, this.valueObjects, ABSENT);
    if (takeMoneyPropImport(this.dtos)) this.usesDecimal = true;
    return out;
  }

  /** The type of a cell: a value, or nothing yet where the type has no value
   *  to start from. */
  cell(field: StateFieldIR): string {
    // One that is given a value to start from holds one from then on; a file
    // input can be cleared.
    const filled = field.init !== undefined && field.type.kind !== "primitive";
    return `${this.value(field.type)}${startsEmpty(field.type) && !filled ? ABSENT : ""}`;
  }

  get decimal(): boolean {
    return this.usesDecimal;
  }

  /** `import type` lines of the records spelled so far; `prefix` leads to `src/`. */
  imports(prefix: string): string {
    return [...this.dtos]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([type, mod]) => `import type { ${type} } from "${mod.replace("../", prefix)}";\n`)
      .join("");
  }
}

export function isJson(t: TypeIR): boolean {
  return t.kind === "primitive" && t.name === "json";
}

/** A type with no zero value: a cell of it is empty until something sets it. */
export function startsEmpty(t: TypeIR): boolean {
  return (
    t.kind === "valueobject" || t.kind === "entity" || (t.kind === "primitive" && t.name === "File")
  );
}

/** True when `e` reads a page or store cell directly, on a live pack. */
export function readsCell(e: ExprIR | undefined, ctx: WalkContext | undefined): boolean {
  if (e?.kind !== "ref" || !ctx || isBuiltinFrozenPack(ctx.pack.manifest?.name)) return false;
  return e.refKind === "store-field" || ctx.stateNames.has(e.name);
}

/** True when `e` reads, or reads through, a cell that starts empty. */
export function readsEmptyCell(e: ExprIR | undefined, ctx: WalkContext | undefined): boolean {
  if (e?.kind === "member") return readsEmptyCell(e.receiver, ctx);
  return e?.kind === "ref" && !!e.type && startsEmpty(e.type) && readsCell(e, ctx);
}

/** True when `e`, on a live pack, may be `undefined` as well as `null`. */
export function admitsBothAbsences(e: ExprIR, ctx: WalkContext): boolean {
  if (readsCell(e, ctx) || readsEmptyCell(e, ctx)) return true;
  return (
    e.kind === "ref" &&
    e.type?.kind === "optional" &&
    ctx.paramNames.has(e.name) &&
    !isBuiltinFrozenPack(ctx.pack.manifest?.name)
  );
}

/** Where a page and a store differ. */
export interface StateSpelling {
  /** A `json` or `File` cell. */
  readonly opaque: string;
  /** A cell holding an aggregate, a part or a value object. */
  readonly named: (name: string) => string;
  /** What "may be absent" adds to a type. */
  readonly absent: string;
}

const number = (): string => "number";
const string = (): string => "string";
const opaque = (_t: TypeIR, cx: StateSpelling): string => cx.opaque;
const named = (t: { name: string }, cx: StateSpelling): string => cx.named(t.name);

type Row = PositionTable<"uiState", StateSpelling, string>["value"];

const VALUE: Row = {
  string,
  int: number,
  long: () => "bigint",
  decimal: number,
  money: () => "Decimal",
  bool: () => "boolean",
  date: string,
  datetime: string,
  guid: string,
  json: opaque,
  File: opaque,
  id: string,
  enum: string,
  valueobject: named,
  model: named,
};

const STATE_TYPE: PositionTable<"uiState", StateSpelling, string> = {
  value: VALUE,
  element: VALUE,
  optional: (inner, cx) => `${stateType(inner, cx)}${cx.absent}`,
  list: (element, cx) => `${stateType(element, cx)}[]`,
};

export function stateType(t: TypeIR, cx: StateSpelling): string {
  return renderAt("uiState", STATE_TYPE, t, cx);
}
