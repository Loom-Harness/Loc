// Server-sourced request defaults: which fields of a request the request door
// fills per request when the body leaves them out.
//
// A `field: T = <expr>` default is applied where a request is bound.  A
// constant rides the wire schema as its `.default(...)`; an ambient value the
// server evaluates per request — `now()` or any `currentUser.*` claim — cannot
// (a schema default is evaluated once, at load), so the field is wire-optional
// and the door coalesces it: the body's value when sent, else the default
// evaluated for this request.
//
// A handler route binds a record field by field, off the query string, a header
// or a form as well as the body, and fills every declared default at the door,
// a constant included (`requestDefaults`); only the derived request component
// applies its constants in its own schema.
//
// Every door that binds a create request reads this one fact — the derived
// create route's factory arguments and a handler route's materialised command
// record alike — so a request answers the same whichever door it comes through.
// `test/system/server-default-census.test.ts` keeps the predicate defined once
// and the reference backend's doors reading it from here.

import type { ExprIR } from "../types/loom-ir.js";
import { exprUsesCurrentUser } from "../types/loom-ir.js";

/**
 * Whether a default expression is SERVER-sourced: an ambient value the server
 * evaluates per request — `now()` or any `currentUser.*` claim.  Neither is in
 * the client-evaluable seed subset (constants and enum members, which never
 * read the clock or the principal), so a client form seeds such a field with
 * its type zero and the server supplies the value.  Sequences and
 * cross-aggregate lookups are not server-sourced.
 */
export function isServerSourcedDefault(e: ExprIR): boolean {
  if (e.kind === "literal" && e.lit === "now") return true;
  return exprUsesCurrentUser(e);
}

/** A request field carrying a lowered default. */
export interface RequestFieldWithDefault {
  name: string;
  default?: ExprIR;
}

/** The fields of a request the door coalesces with their server-sourced
 *  default when the body omits them (wire-optional, filled per request). */
export function serverDefaultedFields<F extends RequestFieldWithDefault>(
  fields: readonly F[],
): (F & { default: ExprIR })[] {
  return fields.filter(
    (f): f is F & { default: ExprIR } =>
      f.default !== undefined && isServerSourcedDefault(f.default),
  );
}

/** Whether filling a request's server-sourced defaults reads the principal, so
 *  the door binds `currentUser` before it builds the request (a bare `now()`
 *  needs no principal). */
export function serverDefaultsReadPrincipal(fields: readonly RequestFieldWithDefault[]): boolean {
  return serverDefaultedFields(fields).some((f) => exprUsesCurrentUser(f.default));
}

/** Every default a request declares, saying which are server-sourced.  A field
 *  with one may be left off the wire, whichever part of the request carries it;
 *  the door fills it. */
export function requestDefaults<F extends RequestFieldWithDefault>(
  fields: readonly F[],
): (F & { default: ExprIR; serverSourced: boolean })[] {
  return fields.flatMap((f) =>
    f.default === undefined
      ? []
      : [{ ...f, default: f.default, serverSourced: isServerSourcedDefault(f.default) }],
  );
}
