// ---------------------------------------------------------------------------
// The TypeScript spelling of a type a frontend names in its own code — a
// component's props and an extern function's signature.  Both are checked by
// the author's code against the same values, so they are one table.
// ---------------------------------------------------------------------------

import { TYPE_POSITIONS, typeKeyOf } from "../../ir/plan/type-positions.js";
import type { TypeIR } from "../../ir/types/loom-ir.js";
import { type PositionTable, renderAt } from "../_type/position.js";

/** What a surface supplies: how it names an entity and what it imports. */
export interface ClientTypeContext {
  /** An entity or record, as the DTO this surface imports for it. */
  readonly entity: (name: string) => string;
  /** `money` is a `Decimal`, and the file needs decimal.js in scope. */
  readonly money: () => string;
  /** A value object's fields, or undefined where the caller has none. */
  readonly fields: (name: string) => readonly { name: string; type: TypeIR }[] | undefined;
  readonly floor: (what: string) => Error;
  /** The spelling of `File`'s wire object. */
  readonly file: string;
  /** What "may be absent" adds to a type; ` | undefined` when not given. */
  readonly absent?: string;
}

const number = (): string => "number";
const string = (): string => "string";

type Row = PositionTable<"clientType", ClientTypeContext, string>["value"];

const VALUE: Row = {
  string,
  int: number,
  long: () => "bigint",
  decimal: number,
  money: (_t, cx) => cx.money(),
  bool: () => "boolean",
  date: string,
  datetime: string,
  guid: string,
  json: () => "unknown",
  File: (_t, cx) => cx.file,
  id: string,
  enum: string,
  // Structural, from the same fields its zod schema is built from: a value
  // object's `<Vo>Schema` lives in whichever aggregate's api module uses it, so
  // there is no one import path to name.
  valueobject: (t, cx) => {
    const declared = cx.fields(t.name);
    if (!declared) throw cx.floor(`value object '${t.name}'`);
    // With `absent` given, a field that may be absent may be missing too, as in
    // the DTO the value is read off.
    const missing = (f: { type: TypeIR }): string =>
      cx.absent !== undefined && f.type.kind === "optional" ? "?" : "";
    const fields = declared.map((f) => `${f.name}${missing(f)}: ${clientTypeTs(f.type, cx)}`);
    return fields.length > 0 ? `{ ${fields.join("; ")} }` : "Record<string, never>";
  },
  record: (t, cx) => cx.entity(t.name),
  model: (t, cx) => cx.entity(t.name),
};

const CLIENT_TYPE: PositionTable<"clientType", ClientTypeContext, string> = {
  value: VALUE,
  element: VALUE,
  optional: (inner, cx) => `${clientTypeTs(inner, cx)}${cx.absent ?? " | undefined"}`,
  list: (element, cx) => `${clientTypeTs(element, cx)}[]`,
};

/** `t` as TypeScript, or `cx.floor` for a type with no spelling — refused at
 *  validation by `loom.frontend-prop-type-unsupported`, so reaching it means an
 *  unvalidated model.  Never `any`: that would void the typed contract. */
export function clientTypeTs(t: TypeIR, cx: ClientTypeContext): string {
  if (t.kind !== "optional" && t.kind !== "array") {
    if (TYPE_POSITIONS.clientType[typeKeyOf(t)].plain !== "render") {
      throw cx.floor(t.kind === "primitive" ? `primitive '${t.name}'` : `type kind '${t.kind}'`);
    }
  }
  return renderAt("clientType", CLIENT_TYPE, t, cx);
}
