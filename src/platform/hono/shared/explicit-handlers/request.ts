// How a route reads one request value: the zod of a path or query param and the
// parse of its wire text.

import { T } from "../../../../generator/typescript/ts-symbols.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
} from "../../../../ir/stdlib/generics.js";
import type { EnrichedBoundedContextIR, ExprIR, TypeIR } from "../../../../ir/types/loom-ir.js";
import { enumPool } from "../../../../ir/util/reachable-types.js";
import { QUERY_BOOL, requiredParam, SORT_DIR_ZOD, zodFor } from "../routes-builder.js";

/** Path-param zod for a wire-coerced route segment.  An id is a guid — a
 *  uuid string, the same `UuidString` the workflow-instance `{id}` param uses;
 *  scalars split numeric/textual. */
export function pathParamZod(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  // An optional (query) param is the inner type's parse, absent allowed — the
  // binding's `== null ? null : …` then hands the handler `T | null`.
  if (t.kind === "optional") return `${paramParse(t.inner, ctx)}.optional()`;
  return requiredParam(paramParse(t, ctx), t);
}

function paramParse(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  if (t.kind === "id") return T.UuidString;
  if (t.kind === "primitive") {
    switch (t.name) {
      case "bool":
        // A path segment is a string, so `z.coerce.boolean()` bound
        // `/flag/false` to `true`.  Same four-spelling parse as a query bool.
        return QUERY_BOOL;
      default:
        // A path segment is text, exactly like a query value: parse it with the
        // query schema, so a `datetime` / `money` / `decimal` arrives as the
        // domain type the handler takes (`z.string()` handed the raw text on),
        // and an `int` / `long` carries the column bound its query schema does.
        return zodFor(t, "query");
    }
  }
  // An enum segment validates against its members.  Inlined: the `<E>Schema`
  // const a query enum names lives in the aggregate's own routes file.
  if (t.kind === "enum") {
    const e = enumPool(ctx).find((x) => x.name === t.name);
    if (e) return `z.enum([${e.values.map((v) => JSON.stringify(v)).join(", ")}])`;
  }
  return "z.string()";
}

/** The query-string parse of a paged route's parameter.  A list arrives as one
 *  repeated key, so a lone value is a list of one.  An enum, alone or in a
 *  list, is validated inline: this router declares no `<E>Schema` for it. */
export function pagedQueryParse(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  if (t.kind === "optional") return `${pagedQueryParse(t.inner, ctx)}.optional()`;
  if (t.kind === "array") {
    const list = `z.array(${pagedQueryParse(t.element, ctx)})`;
    return `z.preprocess((v) => (typeof v === "string" ? [v] : v), ${list})`;
  }
  return t.kind === "enum" ? paramParse(t, ctx) : zodFor(t, "query");
}

/** One query-string slot: a list arrives as one repeated key
 *  ({@link pagedQueryParse}), every other value as a path segment does. */
export function queryParamZod(t: TypeIR, ctx: EnrichedBoundedContextIR): string {
  const inner = t.kind === "optional" ? t.inner : t;
  return inner.kind === "array" ? pagedQueryParse(t, ctx) : pathParamZod(t, ctx);
}

/** A plain identifier: a wire name spelled bare as an object key or member. */
export const IDENT = /^[A-Za-z_$][\w$]*$/;

/** An object key for wire name `wire`: bare when it is an identifier. */
export function wireKey(wire: string): string {
  return IDENT.test(wire) ? wire : JSON.stringify(wire);
}

/** The zod schema of a paged route's `sort` parameter: its column set when
 *  the run reads an aggregate, else any string. */
export function sortZod(columns: readonly string[] | undefined): string {
  return columns ? `z.enum(${JSON.stringify(columns).replace(/,/g, ", ")})` : "z.string()";
}

/** The zod of one paging control: bounded and defaulted, so the body is always
 *  handed a value.  `sort` names no column set of its own: the hand-written body
 *  decides what it orders by. */
export function pageControlZod(name: string): string {
  switch (name) {
    case "page":
      return `z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE}).default(${PAGED_DEFAULT_PAGE})`;
    case "pageSize":
      return `z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE_SIZE}).default(${PAGED_DEFAULT_PAGE_SIZE})`;
    case "sort":
      return `${zodFor({ kind: "primitive", name: "string" }, "query")}.default("")`;
    case "dir":
      return SORT_DIR_ZOD;
    default:
      throw new Error(`internal: '${name}' is not a paging control`);
  }
}

/** One handler param as the route builds it: a record param is an object
 *  literal of its field slots, every other param one wire-coerced local. */
export type Materialised =
  | { kind: "scalar"; name: string }
  | {
      kind: "record";
      name: string;
      fields: { field: string; type: TypeIR; patched?: boolean; default?: ExprIR }[];
      /** Filling a server-sourced default reads the principal. */
      readsPrincipal: boolean;
    };
