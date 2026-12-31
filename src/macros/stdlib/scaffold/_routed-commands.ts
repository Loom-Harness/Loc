// The commands of the author's own that an api routes, as the scaffolded pages
// of an aggregate offer them.
//
//   command AddOrderLine { id: Order id, product: Product id, qty: int }
//   route POST "/orders/{id}/add_line" send Orders.AddOrderLine
//
// Which aggregate a command belongs to is read off its record and its route,
// never off its handler's body: a record whose `id: X id` the route's `{id}`
// fills changes one `X`, and stands on `X`'s Detail page.  One at the create's
// route is what the New page sends, and one at the destroy's stands where the
// delete button would.

import type { AstNode } from "langium";
import { apiContexts } from "../../../language/api-subdomain.js";
import type {
  Aggregate,
  Api,
  CommandHandler,
  PayloadDecl,
  Route,
} from "../../../language/generated/ast.js";
import {
  isCommandHandler,
  isCreate,
  isIdType,
  isOperation,
  isPayloadDecl,
} from "../../../language/generated/ast.js";
import { originOf } from "../../../language/macro-origin.js";
import { recordHandler } from "../../../language/route-target.js";
import { isServedOperation } from "../../../language/served-operation.js";
import { upperFirst } from "../../../util/naming.js";
import { camelId, opDestroy } from "../../../util/openapi-ids.js";
import {
  createSlotOf,
  destroySlotOf,
  routeSlotOf,
  workflowStartTargets,
} from "./_handlers-shared.js";
import { operationBaseName } from "./_operation-names.js";

/** A routed command and the one handler that catches it. */
export interface RoutedCommand {
  /** The api that routes it. */
  readonly api: Api;
  readonly route: Route;
  readonly record: PayloadDecl;
  readonly handler: CommandHandler;
}

/** The commands of the author's own an aggregate's pages offer. */
export interface OwnCommands {
  /** The one at the create's route (`POST /orders`): the New page sends it. */
  readonly create?: RoutedCommand;
  /** Why no form can send what is at the create's route, when none can. */
  readonly noCreate?: string;
  /** The one at the destroy's route (`DELETE /orders/{id}`). */
  readonly destroy?: RoutedCommand;
  /** That one is the aggregate's `Destroy<Agg>` written out, with nothing to ask
   *  for: its button is the aggregate's own delete. */
  readonly destroysAsOwn?: boolean;
  /** The others that change one record, in route order. */
  readonly onRecord: readonly RoutedCommand[];
  /** The aggregate's own create and destroy whose route the author's command
   *  has, so that the page offers no form of theirs. */
  readonly taken: { readonly create: boolean; readonly destroy: boolean };
}

/** What `apis` route for `agg` to commands the author wrote.  A command that
 *  carries the name of a served operation is that operation's own request
 *  (`has handlers`, unfolded), whose form the page has; `replaced` are the
 *  operations that have none, since the author gave their route away.  An
 *  authored command at the create's or the destroy's route is the author's under
 *  any name: what its handler does is not known here. */
export function ownCommands(
  apis: readonly Api[],
  agg: Aggregate,
  replaced: ReadonlySet<AstNode>,
): OwnCommands {
  const operations = new Set(
    agg.members
      .filter(isOperation)
      .filter((op) => isServedOperation(op) && !replaced.has(op))
      .map((op) => operationBaseName(op.name, agg)),
  );
  const seen = new Set<PayloadDecl>();
  const own = apis.flatMap(authoredCommands).filter(({ record }) => {
    if (seen.has(record)) return false;
    seen.add(record);
    return !(record.$container === agg.$container && operations.has(record.name));
  });
  const at = (slot: string) => own.find((c) => routeSlotOf(c.route.method, c.route.path) === slot);
  const create = at(createSlotOf(agg));
  const destroy = at(destroySlotOf(agg));
  const offered = own.filter((c) => unsendable(c) === undefined);
  const onRecord = offered.filter((c) => changes(c, agg));
  return {
    create: create && offered.includes(create) ? create : undefined,
    noCreate: create
      ? unsendable(create)
      : [...replaced].some(isCreate)
        ? elsewhere(apis, agg)
        : undefined,
    destroy: destroy && onRecord.includes(destroy) ? destroy : undefined,
    destroysAsOwn:
      destroy?.record.name === destroyRecordName(agg) &&
      destroy.record.fields.length === 1 &&
      !answersError(destroy),
    onRecord: onRecord.filter((c) => c !== destroy),
    taken: { create: create !== undefined, destroy: destroy !== undefined },
  };
}

/** Why no form creates an `agg` when its create's route sends a record no
 *  `commandHandler` takes.  A workflow's start has the page of that workflow. */
function elsewhere(apis: readonly Api[], agg: Aggregate): string | undefined {
  for (const api of apis) {
    const sends = (api.routes ?? []).find(
      (r) => routeSlotOf(r.method, r.path) === createSlotOf(agg),
    )?.sends;
    const ctx = sends && apiContexts(api).find((c) => c.name === sends.context.$refText);
    if (!ctx || originOf(sends) !== undefined) continue;
    const handler = recordHandler(sends.record, ctx);
    if (handler && isCommandHandler(handler)) continue;
    if (workflowStartTargets(ctx).some((t) => t.primary && t.record === sends.record)) continue;
    return `sends '${ctx.name}.${sends.record}' to no \`commandHandler\``;
  }
  return undefined;
}

/** Whether the command changes one `agg`: the route's `{id}` fills its `id: X id`. */
const changes = ({ route, record }: RoutedCommand, agg: Aggregate): boolean =>
  route.path.split("/").includes("{id}") &&
  record.fields.some(
    (f) =>
      f.name === "id" &&
      !f.type.array &&
      !f.type.optional &&
      isIdType(f.type.base) &&
      f.type.base.target.ref === agg,
  );

/** Every command of the author's own that a route of theirs in `api` sends to a
 *  `commandHandler`.  A route `has routes(of:)` wrote sends the aggregate's own request,
 *  also where the author holds its record (`has handlers`, unfolded). */
function authoredCommands(api: Api): readonly RoutedCommand[] {
  const contexts = apiContexts(api);
  return (api.routes ?? []).flatMap((route) => {
    if (route.method.toUpperCase() === "GET" || originOf(route) !== undefined) return [];
    const ctx = contexts.find((c) => c.name === route.sends?.context.$refText);
    const name = route.sends?.record;
    const record = ctx?.members.find(
      (m): m is PayloadDecl =>
        isPayloadDecl(m) && m.kind === "command" && m.name === name && originOf(m) === undefined,
    );
    const handler = ctx && name ? recordHandler(name, ctx) : undefined;
    return record && handler && isCommandHandler(handler) ? [{ api, route, record, handler }] : [];
  });
}

/** Whether the command answers `T or E`. */
const answersError = ({ handler }: RoutedCommand): boolean =>
  (handler.returnType?.alternatives.length ?? 0) > 0;

export const destroyRecordName = (agg: Aggregate): string =>
  upperFirst(camelId(opDestroy(agg.name)));

/** Why a page's form cannot send the command, or undefined when it can: its
 *  fields all come from the path, the query string or a JSON body, and it
 *  answers JSON or nothing. */
function unsendable({ api, route }: RoutedCommand): string | undefined {
  const bind = route.binds.find((b) => b.source !== "path" && b.source !== "query");
  if (bind)
    return `reads '${bind.field}' from the request's ${bind.rawBody ? "raw body" : `${bind.source} "${bind.wire}"`}`;
  if (route.replies.some((r) => r.rawBody)) return "answers a raw body";
  const redirects = (api.statuses ?? []).some(
    (s) => s.error === route.sends?.record && isRedirect(s.code),
  );
  return redirects ? "answers a redirect" : undefined;
}

const isRedirect = (code: number): boolean => code >= 300 && code < 400;
