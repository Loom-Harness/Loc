// The states a page keeps in its address (`state persist: url { … }`): the
// table that says how each is read and written, and the bindings of the page.
// The runtime is the kit's `src/platform/url-state.ts` and the router binding
// beside it (`./use-url-state.ts`).

import { PAGED_MAX_PAGE, PAGED_MAX_PAGE_SIZE } from "../../ir/stdlib/generics.js";
import type { ExprIR, StateFieldIR, TypeIR } from "../../ir/types/loom-ir.js";
import { ownSizeOf, sizeOf } from "../../ir/util/codec.js";
import { type UrlScalar, urlFieldShape } from "../../ir/util/url-state.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import { type PagingControl, pagingControl } from "../../util/paging-controls.js";
import { R, routeParamRef, urlStateRef, useUrlStateRef } from "./react-symbols.js";
import type { StateTypes } from "./state-type.js";
import { reactStateNow, reactStateSetter } from "./walker/state-setter.js";

/** The module's table and the page's handle on it: reserved spellings
 *  (`spellLocals`), which a name of the model may take. */
const TABLE = "__pageAddress__0";
const HANDLE = "__address__0";

const oneOf = (values: readonly string[]): string =>
  `(text) => ${routeParamRef("enumParam")}(text, [${values.map((v) => JSON.stringify(v)).join(", ")}] as const)`;

/** The reader of each state that goes out as a paging control of a list: the
 *  server refuses the whole list for a value it does not know. */
function controlReaders(body: ExprIR): ReadonlyMap<string, string> {
  const readers = new Map<string, string>();
  walkExprDeep(body, (e) => {
    if (e.kind !== "call" || e.callKind !== "page-api-op") return;
    const columns = e.pageApiOp.sortColumns;
    const reads: Readonly<Record<PagingControl, string | undefined>> = {
      page: `${urlStateRef("countUpTo")}(${PAGED_MAX_PAGE})`,
      pageSize: `${urlStateRef("countUpTo")}(${PAGED_MAX_PAGE_SIZE})`,
      sortKey: columns && oneOf([...columns, ""]),
      sortDir: oneOf(["asc", "desc", ""]),
    };
    for (const [i, arg] of e.args.entries()) {
      const control = pagingControl(e.argNames?.[i] ?? "");
      const read = control && reads[control];
      if (read && arg.kind === "ref") readers.set(arg.name, read);
    }
  });
  return readers;
}

/** The reader of an amount of type `t`, as the address and an input spell one. */
export function moneyReader(t: TypeIR): string {
  const { precision, scale } = sizeOf(t);
  return `(text) => (${routeParamRef("sizedParam")}(text, ${precision}, ${scale}) === undefined ? undefined : new ${R.Decimal}(text))`;
}

/** The reader of a `decimal`, of a size of its own or none. */
export function decimalReader(t: TypeIR): string {
  const size = ownSizeOf(t);
  return size
    ? `(text) => (${routeParamRef("sizedParam")}(text, ${size.precision}, ${size.scale}) === undefined ? undefined : Number(text))`
    : routeParamRef("decimalParam");
}

/** How one text of the address becomes a value, and a value its text where
 *  `String` does not spell it. */
function spelling(
  scalar: UrlScalar,
  enumValues: (name: string) => readonly string[] | undefined,
): { read: string; write?: string } {
  if (scalar.kind === "id") return { read: urlStateRef("guidText") };
  if (scalar.kind === "enum") return { read: oneOf(enumValues(scalar.name) ?? []) };
  switch (scalar.name) {
    case "int":
      return { read: routeParamRef("intParam") };
    case "long":
      return { read: routeParamRef("longParam") };
    case "decimal":
      return { read: decimalReader(scalar) };
    case "money":
      return {
        read: moneyReader(scalar),
        write: "(value) => value.toFixed()",
      };
    case "bool":
      return { read: routeParamRef("boolParam") };
    case "date":
      return { read: routeParamRef("dateParam") };
    case "datetime":
      return { read: routeParamRef("instantParam") };
    case "guid":
      return { read: urlStateRef("guidText") };
    default:
      return { read: urlStateRef("anyText") };
  }
}

/** The table of `fields`, a declaration of the page's module. */
export function urlStateTable(
  fields: readonly StateFieldIR[],
  body: ExprIR,
  cells: StateTypes,
  enumValues: (name: string) => readonly string[] | undefined,
  start: (field: StateFieldIR) => string,
): string {
  const controls = controlReaders(body);
  const rows = fields.map((f) => {
    const shape = urlFieldShape(f.type);
    if (!shape) throw new Error(`internal: no address holds state '${f.name}'`);
    const { read, write } = spelling(shape.scalar, enumValues);
    const make =
      shape.form === "list"
        ? shape.optional
          ? "urlOptionalList"
          : "urlList"
        : shape.optional
          ? "urlOptional"
          : "urlValue";
    const args = [controls.get(f.name) ?? read, start(f), ...(write ? [write] : [])].join(", ");
    return `  ${f.name}: ${urlStateRef(make)}<${cells.value(shape.scalar)}>(${args}),`;
  });
  return [
    "/** The states the address of this page holds. */",
    `const ${TABLE} = {`,
    ...rows,
    "};",
  ].join("\n");
}

/** The handle, ahead of the bindings. */
export const urlStateHandle = (): string => `const ${HANDLE} = ${useUrlStateRef}(${TABLE});`;

/** One state's binding, in the shape `useState` gives one. */
export const urlStateCell = (name: string, asked: boolean): string =>
  `const [${name}, ${reactStateSetter(name)}${asked ? `, ${reactStateNow(name)}` : ""}] = ${HANDLE}.${name};`;

/** Whether `value` is the handle's, for the unread setters (`./unread.ts`). */
export const isUrlStateCell = (value: string): boolean => value.includes(`${HANDLE}.`);
