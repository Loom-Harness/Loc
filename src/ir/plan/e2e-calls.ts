// The calls a `test e2e` body makes on an api (`SalesApi.shipOrder(id: o.id)`)
// and the operations they may name.
//
// An operation is a route of an api the tested deployable serves, named by its
// operation id, as a page names it.  A workflow's own command route is one too,
// though it reaches no handler.  The checks and the test
// renderer both read this list, so a call that validates is a call that sends
// the request the route parses.

import { API_BASE_PATH } from "../../util/api-base.js";
import { PAGING_CONTROLS, PAGING_WIRE, type PagingControl } from "../../util/paging-controls.js";
import { isRequiredCreateInput } from "../enrich/wire-projection.js";
import type {
  ApiIR,
  BoundedContextIR,
  CommandHandlerIR,
  DeployableIR,
  ExprIR,
  QueryHandlerIR,
  RouteIR,
  SystemIR,
  TestE2EIR,
  TestStmtIR,
  TypeIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { macroNameOf } from "../types/origin.js";
import { handlerAction } from "../util/handler-action.js";
import { isTpcConcrete } from "../util/inheritance.js";
import { pagesInReadOrder, writtenPageControls } from "../util/paged-run.js";
import { resolvedRouteOperations, workflowStartRoutes } from "../util/route-operations.js";
import {
  apisServedBy,
  type RoutedParamSource,
  type RoutedRequestSlot,
  routedPagedRun,
  routedParamBindings,
} from "../util/routed-handler.js";
import { walkTestStmtExprsDeep } from "../util/walk.js";
import { commandCreateResult } from "../util/workflow-command-route.js";
import { handlerPatchedTypes } from "./request-slot.js";
import { routeConcurrency } from "./route-concurrency.js";
import { type RouteBodyShape, routeSuccess } from "./route-success.js";
import { workflowRequestParams } from "./workflow-request.js";

/** One `<Api>.<operation>(…)` call as a test body writes it. */
export interface E2eCall {
  readonly api: string;
  readonly operation: string;
  readonly args: readonly ExprIR[];
  /** The name each argument is written with; undefined for a positional one. */
  readonly argNames: readonly (string | undefined)[];
}

/** `e` as a call on one of `apis`, or undefined when it is none. */
export function e2eCallOf(e: ExprIR, apis: readonly Pick<ApiIR, "name">[]): E2eCall | undefined {
  if (e.kind !== "method-call" || e.receiver.kind !== "ref") return undefined;
  const { receiver } = e;
  if (receiver.refKind !== "unknown" || !apis.some((a) => a.name === receiver.name)) {
    return undefined;
  }
  return {
    api: receiver.name,
    operation: e.member,
    args: e.args,
    argNames: e.args.map((_, i) => e.argNames?.[i]),
  };
}

/** Every call on one of `apis` in a test body, in source order. */
export function e2eCallsIn(
  statements: readonly TestStmtIR[],
  apis: readonly Pick<ApiIR, "name">[],
): E2eCall[] {
  const out: E2eCall[] = [];
  for (const s of statements) {
    walkTestStmtExprsDeep(s, (e) => {
      const call = e2eCallOf(e, apis);
      if (call) out.push(call);
    });
  }
  return out;
}

/** The tests of `d` that make a call `asks` names on one of `apis`. */
export function e2eTestsCalling(
  sys: Pick<SystemIR, "e2eTests">,
  d: Pick<DeployableIR, "name">,
  apis: readonly Pick<ApiIR, "name">[],
  asks: (call: E2eCall) => boolean,
): TestE2EIR[] {
  return sys.e2eTests.filter(
    (t) => t.deployableName === d.name && e2eCallsIn(t.statements, apis).some(asks),
  );
}

/** The operation `call` names among `operations`. */
export function e2eOperationOf(
  call: E2eCall,
  operations: readonly E2eOperation[],
): E2eOperation | undefined {
  return operations.find((o) => o.api === call.api && o.id === call.operation);
}

/** One value the route parses, which a call passes by name. */
export interface E2eParam {
  readonly name: string;
  readonly type: TypeIR;
  readonly source: RoutedParamSource;
  /** The name it carries on the wire. */
  readonly wire: string;
  /** The request is refused without it. */
  readonly required: boolean;
}

/** An operation a test body may call on the tested deployable. */
export interface E2eOperation {
  readonly api: string;
  readonly id: string;
  /** Upper case. */
  readonly method: string;
  /** Absolute wire path, `{name}` placeholders kept. */
  readonly path: string;
  readonly params: readonly E2eParam[];
  readonly context: BoundedContextIR;
  /** The route and the handler that answers it; absent on a workflow's own
   *  command route, which reaches none. */
  readonly routed?: {
    readonly route: RouteIR;
    readonly handler: CommandHandlerIR | QueryHandlerIR;
  };
  /** The workflow the route starts. */
  readonly starts?: WorkflowIR;
  /** The route checks an `If-Match` header against the row's version. */
  readonly readsIfMatch: boolean;
  /** The route sends a declared record, so a request with no body field still
   *  carries an empty one (`{}`).  A `-> <Ctx>.<Handler>` route has no record:
   *  with nothing to send, its request has no body. */
  readonly sendsRecord: boolean;
  /** What it answers when it succeeds. */
  readonly answer: E2eAnswer;
  /** The answer is a page here and a plain list on the wire: where a frozen
   *  target serves or shows the context, `has handlers` reads a workflow's
   *  instances, a projection's rows and a row's history whole.  The test client
   *  makes the page, so a test reads one on every target. */
  readonly rowsOnly: boolean;
}

/** `body`: the JSON value itself, the `{ id }` object an `X id` result crosses
 *  as, or none (204). */
export interface E2eAnswer {
  readonly status: number;
  readonly body: RouteBodyShape;
  readonly type?: TypeIR;
}

/** The argument that sends the `If-Match` header: `ifMatch: o.version`. */
export const E2E_IF_MATCH = "ifMatch";

/** The paging controls `h`'s route reads beside its own parameters: a paged run's,
 *  or a hand-written page's (`writtenPageControls`). */
function pagingParams(
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): readonly E2eParam[] {
  const written = new Set(writtenPageControls(h, ctx).map((c) => c.name));
  const read = (name: PagingControl): boolean =>
    routedPagedRun(h) ? PAGING_WIRE[name] === name || !pagesInReadOrder(h) : written.has(name);
  return PAGING_CONTROLS.filter(read).map(
    (name): E2eParam => ({
      name,
      type: {
        kind: "primitive",
        name: name === "page" || name === "pageSize" ? "int" : "string",
      },
      source: "query",
      wire: PAGING_WIRE[name],
      required: false,
    }),
  );
}

/** The operations `d` answers, over the apis it serves: per api its routes in
 *  written order, then its workflow starts. */
export function e2eOperations(
  d: Pick<DeployableIR, "serves">,
  apis: readonly ApiIR[],
  contexts: readonly BoundedContextIR[],
): E2eOperation[] {
  return apisServedBy(d as DeployableIR, apis).flatMap((api) => {
    const out: E2eOperation[] = [];
    const add = (op: E2eOperation): void => {
      if (!out.some((o) => o.id === op.id)) out.push(op);
    };
    for (const r of resolvedRouteOperations(api.routes, contexts)) {
      const { handler } = r.routed;
      const rowsOnly = readsWholeList(handler, r.context);
      add({
        api: api.name,
        id: r.operation.id,
        method: r.operation.method,
        path: r.operation.path,
        params: routedParams(r.route, handler, r.context),
        context: r.context,
        routed: { route: r.route, handler },
        ...(r.routed.kind === "command" && r.routed.start
          ? { starts: r.routed.start.workflow }
          : {}),
        sendsRecord: r.route.binding.kind === "send",
        readsIfMatch: routeConcurrency(r.route, r.context, handler)?.readsIfMatch ?? false,
        answer: {
          ...routeSuccess(api, r.route, handler),
          ...(handler.returnType ? { type: testedType(handler.returnType, rowsOnly) } : {}),
        },
        rowsOnly,
      });
    }
    for (const s of workflowStartRoutes(api.routes, contexts)) {
      add({
        api: api.name,
        id: s.id,
        method: "POST",
        path: `${API_BASE_PATH}${s.route.path}`,
        params: workflowRequestParams(s.workflow, s.context).map((p) => ({
          name: p.name,
          type: p.type,
          source: "body",
          wire: p.name,
          required: p.type.kind !== "optional",
        })),
        context: s.context,
        starts: s.workflow,
        sendsRecord: true,
        readsIfMatch: false,
        answer: commandAnswer(s.workflow),
        rowsOnly: false,
      });
    }
    return out;
  });
}

/** Whether `h` is a scaffolded read that answers the whole list where a live
 *  target's answers a page (`E2eOperation.rowsOnly`).  A list an author's own
 *  handler declares is read as declared. */
function readsWholeList(
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: Pick<BoundedContextIR, "aggregates" | "repositories">,
): boolean {
  if (macroNameOf(h.origin) !== "handlers" || h.returnType?.kind !== "array") return false;
  return pagesInReadOrder(h) || readsOwnTableSubtype(h, ctx);
}

/** Whether `h` is the list read of a subtype with a table of its own, which a
 *  frozen backend answers whole. */
function readsOwnTableSubtype(
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: Pick<BoundedContextIR, "aggregates" | "repositories">,
): boolean {
  const action = handlerAction(h, ctx);
  return (
    action?.kind === "find" &&
    action.find.name === "all" &&
    isTpcConcrete(action.aggregate, ctx.aggregates) &&
    action.aggregate.persistedAs !== "eventLog" &&
    (action.aggregate.savingShape ?? "relational") === "relational"
  );
}

const testedType = (t: TypeIR, rowsOnly: boolean): TypeIR =>
  rowsOnly && t.kind === "array" ? { kind: "genericInstance", ctor: "paged", arg: t.element } : t;

/** A workflow's own command route answers its create's bare result, or 204. */
function commandAnswer(wf: WorkflowIR): E2eAnswer {
  const result = commandCreateResult(wf);
  return result ? { status: 200, body: "value", type: result.type } : { status: 204, body: "none" };
}

function routedParams(
  route: RouteIR,
  handler: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): E2eParam[] {
  // A merge patch may leave any of its fields out.
  const patched = handlerPatchedTypes(ctx, handler);
  const mayOmit = (s: RoutedRequestSlot, inRecord: boolean): boolean =>
    s.source !== "path" &&
    (patched.has(s.name) || (inRecord ? !isRequiredCreateInput(s) : s.type.kind === "optional"));
  const out = routedParamBindings(route, handler, ctx).flatMap((b) =>
    b.slots.map(
      (s): E2eParam => ({
        name: s.name,
        type: s.type,
        source: s.source,
        wire: s.wire,
        required: !mayOmit(s, b.record !== undefined),
      }),
    ),
  );
  return [...out, ...pagingParams(handler, ctx)];
}
