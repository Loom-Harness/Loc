// ---------------------------------------------------------------------------
// The TypeScript type of a `state` cell, for a page's `useState` and a store's
// interface.
// ---------------------------------------------------------------------------

import type { TypeIR } from "../../ir/types/loom-ir.js";
import { type PositionTable, renderAt } from "../_type/position.js";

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
  long: number,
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
