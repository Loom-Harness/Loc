// How an explicit route answers optimistic concurrency.
//
// A `versioned` aggregate's derived routes send the row's entity-tag on a
// read and read `If-Match` on a write (`ir/enrich/version-check.ts`).  A
// route that reaches a handler answers the same, decided by the handler's
// shape and nothing else, so a hand-written handler and a macro's behave
// alike:
//
//   - the handler loads a `versioned` row at the top level of its body
//     (`let v = <Repo>.getById(<id>)`) by an id that is a param of the
//     handler, or a field of its request record;
//   - a COMMAND handler that then writes that row (a saved operation call, or
//     a delete) compares the client's `If-Match` with the loaded version right
//     after the load and refuses a stale tag with 409.  An absent header is no
//     client check: the save still guards on the loaded version;
//   - a QUERY handler whose result is that loaded row sends its version as
//     the `ETag` response header.
//
// A ROUTE takes part when the load's id is a `{token}` of its path: it reads
// `If-Match`, declares the 409 and sends the `ETag`.  Every backend reads this
// fact; none re-derives it.

import {
  destroyVersionCheck,
  operationVersionCheck,
  readsIfMatch,
  versionCheckField,
} from "../enrich/version-check.js";
import type {
  AggregateIR,
  BoundedContextIR,
  CommandHandlerIR,
  ExprIR,
  QueryHandlerIR,
  RouteIR,
} from "../types/loom-ir.js";
import { bodyEffects } from "../util/effects.js";
import { routePathTokens } from "../util/route-path.js";
import { getByIdSendsETag } from "./version-rung.js";

export interface RouteConcurrency {
  readonly aggregate: AggregateIR;
  /** The `let` that holds the loaded row. */
  readonly loadedVar: string;
  /** Index, in the handler's statements, of the load. */
  readonly loadIndex: number;
  /** The load's id argument. */
  readonly idArg: ExprIR;
  /** The field the row's version is read from. */
  readonly versionField: string;
  /** A command handler's write compares `If-Match` with the loaded version. */
  readonly readsIfMatch: boolean;
  /** A query handler's answer sends the loaded version as `ETag`. */
  readonly sendsETag: boolean;
}

/** The name an id argument is bound by: a param itself, or the `id` field of
 *  a request record param. */
function paramIdName(arg: ExprIR): string | undefined {
  if (arg.kind === "ref" && arg.refKind === "param") return arg.name;
  return arg.kind === "member" && arg.receiver.kind === "ref" && arg.receiver.refKind === "param"
    ? arg.member
    : undefined;
}

/** The concurrency a handler's body answers: its versioned load and what the
 *  load guards.  The body carries it wherever the handler runs, so a caller
 *  that passes no `If-Match` (a bus `send`, a route whose id is not a path
 *  token) is unchecked by the client and still guarded by the save. */
export function handlerConcurrency(
  ctx: Pick<BoundedContextIR, "aggregates" | "queryHandlers">,
  handler: CommandHandlerIR | QueryHandlerIR,
): RouteConcurrency | undefined {
  if (handler.extern) return undefined;
  const isQuery = (ctx.queryHandlers ?? []).includes(handler as QueryHandlerIR);
  for (let i = 0; i < handler.statements.length; i++) {
    const s = handler.statements[i]!;
    if (s.kind !== "repo-let" || s.op !== "load" || !s.args[0]) continue;
    const aggregate = ctx.aggregates.find((a) => a.name === s.aggName);
    if (!aggregate || paramIdName(s.args[0]) === undefined) continue;
    const base = { aggregate, idArg: s.args[0], loadIndex: i, loadedVar: s.name };
    if (isQuery) {
      const check = operationVersionCheck(aggregate);
      const answersRow = handler.returnValue?.kind === "ref" && handler.returnValue.name === s.name;
      if (
        !answersRow ||
        !getByIdSendsETag(aggregate) ||
        !("guard" in check) ||
        check.guard !== "row-version"
      ) {
        continue;
      }
      return {
        ...base,
        readsIfMatch: false,
        sendsETag: true,
        versionField: versionCheckField(check),
      };
    }
    const deletes = handler.statements.some(
      (d) => d.kind === "repo-delete" && d.entity.kind === "ref" && d.entity.name === s.name,
    );
    // The body persists the loaded row wherever its save is derived: at exit,
    // after an operation call, or inside an expected-failure result's arms.
    const saves = bodyEffects(handler, undefined).some(
      (e) => e.kind === "persist" && e.name === s.name,
    );
    if (!deletes && !saves) continue;
    const check = deletes ? destroyVersionCheck(aggregate) : operationVersionCheck(aggregate);
    if (
      !readsIfMatch(check) ||
      check.checksVersion !== "if-match" ||
      check.guard !== "row-version"
    ) {
      continue;
    }
    return {
      ...base,
      readsIfMatch: true,
      sendsETag: false,
      versionField: versionCheckField(check),
    };
  }
  return undefined;
}

/** The concurrency answer of `route`, served through `handler`: the handler's
 *  when the load's id is a `{token}` of the route path, else undefined (the
 *  route reads no `If-Match` and sends no `ETag`). */
export function routeConcurrency(
  route: RouteIR,
  ctx: Pick<BoundedContextIR, "aggregates" | "queryHandlers">,
  handler: CommandHandlerIR | QueryHandlerIR,
): RouteConcurrency | undefined {
  const cc = handlerConcurrency(ctx, handler);
  const idName = cc ? paramIdName(cc.idArg) : undefined;
  return cc && idName !== undefined && routePathTokens(route.path).includes(idName)
    ? cc
    : undefined;
}
