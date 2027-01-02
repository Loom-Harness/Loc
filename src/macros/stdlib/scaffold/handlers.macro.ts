import { diagMessage } from "../../../diagnostics/messages.js";
import { contextMembers } from "../../../language/builtin-libraries.js";
import {
  type Aggregate,
  isAggregate,
  type Parameter,
  type Projection,
  type Workflow,
} from "../../../language/generated/ast.js";
import { isPatchOperation } from "../../../language/patch-stmt.js";
import { builtinAggregate } from "../../../util/builtin-aggregates.js";
import { CAN_RESULT } from "../../../util/builtin-type-names.js";
import { EVENT_STREAM_VERB, eventStreamUnionName } from "../../../util/event-stream.js";
import { repoOpVerb } from "../../../util/repository-contract.js";
import { SOFT_DELETABLE } from "../../../util/soft-delete.js";
import type { BoundedContext, Expression } from "../../api/index.js";
import {
  builderCall,
  callChain,
  callStmt,
  canExpr,
  cloneTypeHead,
  cloneTypeRef,
  commandHandler,
  defineMacro,
  failStmt,
  field,
  idRef,
  letStmt,
  matchStmt,
  memberAccess,
  namedType,
  nameRef,
  param,
  primType,
  query,
  queryHandler,
  removeRow,
  response,
  returnStmt,
  rowsOf,
} from "../../api/index.js";
import { revives } from "../softDelete/_soft-deletable.js";
import { contractRecords, fieldsFromParams, idField } from "./_contracts-shared.js";
import {
  canHandlerName,
  canRecordName,
  carriesError,
  createRequestMembers,
  errorNames,
  eventStreamHandlerName,
  eventStreamReadTargets,
  type HandlerTarget,
  handledDeclarations,
  handlerTargets,
  historyHandlerName,
  historyReadTargets,
  ID_PARAM,
  instanceGetHandlerName,
  instanceListHandlerName,
  instanceReadTargets,
  instanceRecordFields,
  instanceRecordName,
  isErrorVariant,
  listHandlerName,
  listReadTargets,
  PROJECTION_KEY_PARAM,
  permissionQueryTargets,
  projectionGetHandlerName,
  projectionListHandlerName,
  projectionReadTargets,
  queryProjectionReadTargets,
  queryRecordName,
  recordLocal,
  scaffoldNameTakenMessages,
  targetHandlerName,
  targetRecordName,
  unpagedListTargets,
} from "./_handlers-shared.js";
import {
  checkListArgs,
  fieldsCallFor,
  hasFilters,
  listFilterDecls,
  listFilterName,
  listFilters,
} from "./_list-filters.js";
import {
  filtersList,
  handlersCalls,
  hasWrittenHandlers,
  operationBaseName,
} from "./_operation-names.js";

/** Emit an application-layer `commandHandler` / `queryHandler` for every
 * eligible source of every aggregate in the host context
 * (unfoldable-api-derivation.md, A3 + A3.2).
 *
 *   context Ordering has handlers {
 *     aggregate Order {
 *       code: string
 *       status: string
 *       create(code: string) { … }
 *       operation cancel() { … }
 *     }
 *   }
 *
 *   ↓ Ordering gains
 *
 *   query GetOrderById { id: Order id }  // and one record per handler below
 *   queryHandler   GetOrderById(query: GetOrderById): OrderResponse { let order = Orders.get(query.id)  return order }
 *   commandHandler CreateOrder(cmd: CreateOrder): Order id {
 *     let order = Order.create(code: cmd.code, status: cmd.status)
 *     return order.id
 *   }
 *   commandHandler CancelOrder(cmd: CancelOrder) {
 *     let order = Orders.get(cmd.id)
 *     order.cancel()
 *   }
 *   queryHandler   ListOrders(query: ListOrders): Order paged { let result = Orders.all()  return result }
 *   queryHandler   canShipOrder(query: CanShipOrder): CanResult {   // `ship` has a `when`
 *     let order = Orders.get(query.id)
 *     return CanResult { allowed: can order.ship() }
 *   }
 *
 * A permission query answers whether an operation would run now (its gates,
 * in ladder order).  It is scaffolded for every public operation with a `when`
 * guard none of whose gates reads a parameter, and answers the built-in
 * `CanResult { allowed: bool }`.
 * The list handler pages every row through the aggregate's own list read, and
 * `routes` serves it at `GET /<aggs>`.
 *
 * Each handler consumes the `command`/`query` contract record `_contracts-
 * shared` splices alongside it (the two derive their field sets from the same
 * source, so a handler body's `cmd.<field>` / `query.<field>` always names a
 * record field).  A handler takes that one record and nothing else: a path
 * `{id}` binds the record's `id`, and a read with no input takes an empty one.
 * Read handlers (getById / find over the aggregate) declare a `<Agg>Response`
 * return — the wire is already that shape (transport projects the entity), so
 * the declaration only aligns with reality.
 *
 * `search: [title], filters: [status, due]` put a search and filters on a list, and
 * `searchFields()` / `filterFields()` stand for the fields that qualify (`_list-filters.ts`).
 *
 * `has handlers(of: Order)` writes what belongs to one aggregate, workflow (its instance
 * reads) or projection, and `unfold` opens `has handlers` into one such call each.
 *
 * Host-local: the handlers splice into the context's own `members[]`, so the
 * subtree-splice invariant is untouched.  Pairs with `routes`, which emits
 * the matching `route`s from the same `handlerTargets` selection — a route can
 * never target a handler this macro didn't emit. */
export default defineMacro({
  name: "handlers",
  target: "context",
  late: true,
  apiVersion: 1,
  description:
    "Emits a commandHandler/queryHandler for every operation, create, find, and " +
    "get-by-id read of every aggregate in the context (load/construct via the " +
    "aggregate's repository or factory, then the op-call / find / return).",
  params: {
    of: {
      kind: "ref",
      of: ["Aggregate", "BuiltinAggregate", "Workflow", "Projection"],
      optional: true,
    },
    search: { kind: "fields", macro: "searchFields", optional: true },
    filters: { kind: "fields", macro: "filterFields", optional: true },
  },
  levels: ({ target, args }) =>
    args.of === undefined
      ? handledDeclarations(target as BoundedContext).map((of) => ({
          of,
          // The lists stay macros, so each still follows the model.
          ...(isAggregate(of)
            ? {
                search: fieldsCallFor(of, "search", args.search),
                filters: fieldsCallFor(of, "filters", args.filters),
              }
            : {}),
        }))
      : undefined,
  expand({ target, args, error, facts }) {
    const ctx = target as BoundedContext;
    const of = args.of as Handled | undefined;
    if (of && !mayWrite(ctx, of, error)) return [];
    if (!checkListArgs(ctx, of, args.search, args.filters, error)) return [];
    const mine = (decl: Handled): boolean => of === undefined || of === decl;
    const ofMine = ({ agg }: { readonly agg: Aggregate }): boolean => mine(agg);
    // A name an authored declaration holds is never taken over silently: the
    // scaffold refuses it, leaves that declaration its name and emits nothing
    // else under it.
    const taken = new Set<string>();
    for (const { name, owner, message } of scaffoldNameTakenMessages(ctx)) {
      taken.add(name);
      // Each call answers for what it writes itself.
      if (of === undefined || of.name === owner) error?.("loom.scaffold-name-taken", message);
    }
    // Contract records first, then the handlers: `unfold` prints the API
    // contract before the code that realises it.
    const errors = errorNames(ctx);
    // A read that takes no input still takes its own record, an empty one: a
    // route sends a record, so every handler has one.
    const emptyRecords: ReturnType<typeof query>[] = [];
    const noInput = (handler: string) => {
      emptyRecords.push(query(queryRecordName(handler), []));
      return [param(QUERY, namedType(queryRecordName(handler)))];
    };
    const handlers = handlerTargets(ctx)
      .filter(ofMine)
      .map((t) => buildHandler(t, errors));
    // What a list is filtered by: `query ListTasks { q: string? … }` and `criterion
    // ListTasksFilter(q: string?, …) of Task = …`, and the call `ListTasksFilter(query.q, …)`.
    const filterDecls: ReturnType<typeof listFilterDecls>["record" | "criterion"][] = [];
    const filteredBy = (agg: Aggregate): { params: Parameter[]; args: Expression[] } => {
      const list = listHandlerName(agg, ctx);
      const filters = listFilters(agg, args.search, args.filters, error);
      if (!hasFilters(filters)) return { params: noInput(list), args: [] };
      const record = queryRecordName(list);
      const decls = listFilterDecls(agg, list, record, filters, QUERY);
      filterDecls.push(decls.record, decls.criterion);
      return { params: [param(QUERY, namedType(record))], args: [decls.applied] };
    };
    const untaken = ({ agg }: { readonly agg: Aggregate }): boolean => {
      const list = listHandlerName(agg, ctx);
      const names = filtersList(ctx, agg.name)
        ? [list, queryRecordName(list), listFilterName(list)]
        : [list];
      return mine(agg) && !names.some((name) => taken.has(name));
    };
    const lists = listReadTargets(ctx, facts)
      .filter(untaken)
      .map((t) => ({ ...t, by: filteredBy(t.agg) }))
      .map(({ agg, repo, by }) =>
        queryHandler(
          listHandlerName(agg, ctx),
          by.params,
          // As a type, `AuditEntry` is the history record; its rows here are the
          // aggregate's, which the response record names.
          namedType(builtinAggregate(agg.name) ? `${agg.name}Response` : agg.name, { paged: true }),
          [
            letStmt(
              "result",
              memberAccess(rowsOf(agg.name, repo.name), repoOpVerb("select-many"), {
                call: true,
                args: by.args,
              }),
            ),
            returnStmt(nameRef("result")),
          ],
        ),
      );
    const unpagedLists = unpagedListTargets(ctx, facts)
      .filter(untaken)
      .map((t) => ({ ...t, by: filteredBy(t.agg) }))
      .map(({ agg, repo, by }) =>
        queryHandler(
          listHandlerName(agg, ctx),
          by.params,
          namedType(`${agg.name}Response`, { array: true }),
          [
            letStmt(
              "result",
              memberAccess(rowsOf(agg.name, repo.name), repoOpVerb("select-many"), {
                call: true,
                args: by.args,
              }),
            ),
            returnStmt(nameRef("result")),
          ],
        ),
      );
    const canTargets = permissionQueryTargets(ctx).filter(
      ({ agg, op }) =>
        mine(agg) &&
        !taken.has(canHandlerName(operationBaseName(op.name, agg))) &&
        !taken.has(canRecordName(operationBaseName(op.name, agg))),
    );
    const canRecords = canTargets.map(({ agg, op }) =>
      query(canRecordName(operationBaseName(op.name, agg)), [idField(agg.name)]),
    );
    const cans = canTargets.map(({ agg, repo, op }) =>
      queryHandler(
        canHandlerName(operationBaseName(op.name, agg)),
        [param(QUERY, namedType(canRecordName(operationBaseName(op.name, agg))))],
        namedType(CAN_RESULT),
        [
          loadById(agg.name, repo.name, QUERY),
          returnStmt(
            builderCall(CAN_RESULT, [
              { name: "allowed", value: canExpr(recordLocal(agg.name), op.name) },
            ]),
          ),
        ],
      ),
    );
    // Whether the context's lists are read a page at a time: a frozen backend or
    // ui reads the whole lists it was frozen with.
    const pagedLists = facts?.servedLive?.(ctx.name) ?? true;
    const listOf = { [pagedLists ? "paged" : "array"]: true };
    // The history read: `GetOrderHistory(query) { let h = Orders.history(query.id) }`.
    const histories = historyReadTargets(ctx).filter(
      ({ agg }) =>
        mine(agg) &&
        !taken.has(historyHandlerName(agg.name)) &&
        !taken.has(queryRecordName(historyHandlerName(agg.name))),
    );
    const historyRecords = histories.map(({ agg }) =>
      query(queryRecordName(historyHandlerName(agg.name)), [idField(agg.name)]),
    );
    const historyReads = histories.map(({ agg, repo }) =>
      queryHandler(
        historyHandlerName(agg.name),
        [param(QUERY, namedType(queryRecordName(historyHandlerName(agg.name))))],
        primType("AuditEntry", listOf),
        [
          letStmt(
            "h",
            memberAccess(rowsOf(agg.name, repo.name), "history", {
              call: true,
              args: [memberAccess(nameRef(QUERY), ID_PARAM)],
            }),
          ),
          returnStmt(nameRef("h")),
        ],
      ),
    );
    // The event-stream read: `AccountEvents(query): AccountEvent paged`.
    const streams = eventStreamReadTargets(ctx).filter(
      ({ agg }) => mine(agg) && !taken.has(eventStreamHandlerName(agg.name)),
    );
    const streamRecords = streams.map(({ agg }) =>
      query(queryRecordName(eventStreamHandlerName(agg.name)), [idField(agg.name)]),
    );
    const streamReads = streams.map(({ agg, repo }) =>
      queryHandler(
        eventStreamHandlerName(agg.name),
        [param(QUERY, namedType(queryRecordName(eventStreamHandlerName(agg.name))))],
        namedType(eventStreamUnionName(agg.name), { paged: true }),
        [
          letStmt(
            "events",
            memberAccess(rowsOf(agg.name, repo.name), EVENT_STREAM_VERB, {
              call: true,
              args: [memberAccess(nameRef(QUERY), ID_PARAM)],
            }),
          ),
          returnStmt(nameRef("events")),
        ],
      ),
    );
    // A folded projection's reads: `ListTotals(query) { let result = Totals.all() }` and
    // `GetTotals(query) { let result = Totals.get(query.key) }`.
    const projections = projectionReadTargets(ctx).filter(
      ({ projection: p }) =>
        mine(p) &&
        !taken.has(projectionListHandlerName(p.name)) &&
        !taken.has(projectionGetHandlerName(p.name)) &&
        !taken.has(queryRecordName(projectionGetHandlerName(p.name))),
    );
    const projectionRecords = projections.map(({ projection: p, key }) =>
      query(queryRecordName(projectionGetHandlerName(p.name)), [
        field(PROJECTION_KEY_PARAM, cloneTypeRef(key.type)),
      ]),
    );
    const projectionReads = projections.flatMap(({ projection: p }) => [
      queryHandler(
        projectionListHandlerName(p.name),
        noInput(projectionListHandlerName(p.name)),
        namedType(p.name, listOf),
        [
          letStmt("result", memberAccess(nameRef(p.name), "all", { call: true, args: [] })),
          returnStmt(nameRef("result")),
        ],
      ),
      queryHandler(
        projectionGetHandlerName(p.name),
        [param(QUERY, namedType(queryRecordName(projectionGetHandlerName(p.name))))],
        namedType(p.name),
        [
          letStmt(
            "result",
            memberAccess(nameRef(p.name), "get", {
              call: true,
              args: [memberAccess(nameRef(QUERY), PROJECTION_KEY_PARAM)],
            }),
          ),
          returnStmt(nameRef("result")),
        ],
      ),
    ]);
    // A query-time projection's read: `ListCheap(query) { let result = Cheap.all() }`,
    // `GetStats(query) { let result = Stats.get() }`, and with parameters
    // `ListUnder(query) { let result = Under(query.max).all() }`.
    const queryTimeReads = queryProjectionReadTargets(ctx).filter(
      ({ projection: p, handler, params }) =>
        mine(p) &&
        !taken.has(handler) &&
        (params.length === 0 || !taken.has(queryRecordName(handler))),
    );
    const queryTimeRecords = queryTimeReads
      .filter(({ params }) => params.length > 0)
      .map(({ handler, params }) => query(queryRecordName(handler), fieldsFromParams(params)));
    const queryTimeHandlers = queryTimeReads.map(({ projection: p, shape, handler, params }) => {
      const read = memberAccess(
        params.length > 0
          ? callChain(
              p.name,
              params.map((q) => memberAccess(nameRef(QUERY), q.name)),
            )
          : nameRef(p.name),
        shape === "many" ? "all" : "get",
        { call: true, args: [] },
      );
      return queryHandler(
        handler,
        params.length > 0 ? [param(QUERY, namedType(queryRecordName(handler)))] : noInput(handler),
        namedType(p.name, shape === "many" ? listOf : {}),
        [letStmt("result", read), returnStmt(nameRef("result"))],
      );
    });
    // A workflow's instance reads, answered as its `<W>Instance` record:
    // `ListShipInstances(query) { let result = Ship.instances() }` and
    // `GetShipInstance(query) { let instance = Ship.instance(query.id) }`.
    const instances = instanceReadTargets(ctx).filter(
      ({ workflow: w }) =>
        mine(w) &&
        !taken.has(instanceRecordName(w.name)) &&
        !taken.has(instanceListHandlerName(w.name)) &&
        !taken.has(instanceGetHandlerName(w.name)) &&
        !taken.has(queryRecordName(instanceGetHandlerName(w.name))),
    );
    const instanceRecords = instances.flatMap(({ workflow: w, key }) => [
      response(
        instanceRecordName(w.name),
        instanceRecordFields(w, key).map((f) => field(f.name, cloneTypeRef(f.type))),
      ),
      query(queryRecordName(instanceGetHandlerName(w.name)), [
        field(ID_PARAM, cloneTypeRef(key.type!)),
      ]),
    ]);
    const instanceReads = instances.flatMap(({ workflow: w }) => [
      queryHandler(
        instanceListHandlerName(w.name),
        noInput(instanceListHandlerName(w.name)),
        namedType(instanceRecordName(w.name), listOf),
        [
          letStmt("result", memberAccess(nameRef(w.name), "instances", { call: true, args: [] })),
          returnStmt(nameRef("result")),
        ],
      ),
      queryHandler(
        instanceGetHandlerName(w.name),
        [param(QUERY, namedType(queryRecordName(instanceGetHandlerName(w.name))))],
        namedType(instanceRecordName(w.name)),
        [
          letStmt(
            "instance",
            memberAccess(nameRef(w.name), "instance", {
              call: true,
              args: [memberAccess(nameRef(QUERY), ID_PARAM)],
            }),
          ),
          returnStmt(nameRef("instance")),
        ],
      ),
    ]);
    return [
      ...contractRecords(ctx, taken, mine),
      ...canRecords,
      ...historyRecords,
      ...streamRecords,
      ...projectionRecords,
      ...instanceRecords,
      ...queryTimeRecords,
      ...emptyRecords,
      ...filterDecls,
      ...handlers,
      ...lists,
      ...unpagedLists,
      ...cans,
      ...historyReads,
      ...streamReads,
      ...projectionReads,
      ...instanceReads,
      ...queryTimeHandlers,
    ];
  },
});

/** What a `has handlers(of: …)` names. */
type Handled = Aggregate | Workflow | Projection;

/** Whether `handlers(of: <of>)` stands: beside no other `handlers` for it, on the context
 *  that declares it, and with something to write. */
function mayWrite(
  ctx: BoundedContext,
  of: Handled,
  error: ((code: `loom.${string}`, message: string) => void) | undefined,
): boolean {
  const { name } = of;
  const context = ctx.name;
  const said = handlersCalls(ctx);
  const refusal = !contextMembers(ctx).includes(of)
    ? diagMessage("loom.scaffold-handlers-of", { name, context })
    : said.includes(undefined)
      ? diagMessage("loom.scaffold-handlers-of#beside-all", { name, context })
      : hasWrittenHandlers(ctx, name)
        ? diagMessage("loom.scaffold-handlers-of#twice", { name, context })
        : !handledDeclarations(ctx).includes(of)
          ? diagMessage("loom.scaffold-handlers-of#nothing", { name, context })
          : undefined;
  if (refusal !== undefined) error?.("loom.scaffold-handlers-of", refusal);
  return refusal === undefined;
}

/** Build the `commandHandler` / `queryHandler` AST for one target.  Each
 * handler takes a SINGLE `command`/`query` record param (the contract record
 * `_contracts-shared` splices alongside it) and references its fields as
 * `cmd.<field>` / `query.<field>`, the path's id among them.  The body shape otherwise mirrors the
 * hand-written handler — the same IR the equivalent explicit source lowers to. */
function buildHandler(t: HandlerTarget, errors: ReadonlySet<string>) {
  switch (t.kind) {
    case "operation": {
      const opParams = t.op.params.filter((p) => p.type != null);
      // `(cmd: <Op><Agg>)` — the record carries the `id` and the op's
      // own params.
      const params = [recordParam(t)];
      // `let <agg> = <Repo>.get(cmd.id)`
      const load = loadById(t.agg.name, t.repo.name, CMD, revives(t.agg, t.op));
      // A `patch(…)` update takes the command whole: which fields the request
      // carried travels with the record.
      const args = () =>
        isPatchOperation(t.op) && opParams.length > 0
          ? [nameRef(CMD)]
          : opParams.map((p) => memberAccess(nameRef(CMD), p.name));
      const result = t.op.returnType;
      if (result && carriesError(result, errors)) {
        // An expected failure (`T or E`) is the handler's answer: the result is
        // bound and every variant returned from its own arm, so an error answers
        // its mapped status and rolls the command back, as a hand-written
        // handler of the same shape does.
        //   let result = <agg>.<op>(cmd.<p>, …)
        //   match result { <Variant> value => { return value } …  <Error> value => { fail value } … }
        const call = letStmt(
          "result",
          memberAccess(nameRef(recordLocal(t.agg.name)), t.op.name, { call: true, args: args() }),
        );
        const arms = [result, ...result.alternatives].map((variant) => ({
          variant: cloneTypeHead(variant),
          binding: "value",
          body: [
            isErrorVariant(variant, errors)
              ? failStmt(nameRef("value"))
              : returnStmt(nameRef("value")),
          ],
        }));
        return commandHandler(
          targetHandlerName(t),
          params,
          [load, call, matchStmt(nameRef("result"), arms)],
          { returnType: cloneTypeRef(result) },
        );
      }
      if (result) {
        // A value result is the handler's answer, declared with the operation's
        // own type, so the route answers `200 <value>` as a derived one does.
        //   let result = <agg>.<op>(cmd.<p>, …)
        //   return result
        return commandHandler(
          targetHandlerName(t),
          params,
          [
            load,
            letStmt(
              "result",
              memberAccess(nameRef(recordLocal(t.agg.name)), t.op.name, {
                call: true,
                args: args(),
              }),
            ),
            returnStmt(nameRef("result")),
          ],
          { returnType: cloneTypeRef(result) },
        );
      }
      // `<agg>.<op>(cmd.<p>, …)` — the op's args read off the command record.
      return commandHandler(targetHandlerName(t), params, [
        load,
        callStmt([recordLocal(t.agg.name), t.op.name], args()),
      ]);
    }
    case "create": {
      // A create handler takes the aggregate's create-INPUT fields (the same
      // shape the factory `<Agg>.create(...)` accepts and the create command
      // record exposes) as a single `cmd: Create<Agg>` body record.
      // A concrete's factory takes its abstract base's fields too, so the
      // inherited ones are passed through with its own.
      const fields = createRequestMembers(t.agg, t.create).filter((f) => f.type != null);
      const params = [recordParam(t)];
      const factoryMember =
        t.agg.persistedAs === "eventLog" && t.create.name ? t.create.name : "create";
      const body = [
        // `let <agg> = <Agg>.create(<field>: cmd.<field>, …)` — a factory-let;
        // each argument reads off the command record.  An event-sourced
        // aggregate's named create is called by its name
        // (`<Agg>.open(…)`), the spelling that binds the create's params.
        // `computeSaves` persists the constructed record at exit.
        letStmt(
          recordLocal(t.agg.name),
          memberAccess(nameRef(t.agg.name), factoryMember, {
            call: true,
            namedArgs: fields.map((f) => ({
              name: f.name,
              value: memberAccess(nameRef(CMD), f.name),
            })),
          }),
        ),
        // `return <agg>.id` — the new aggregate's id.
        returnStmt(memberAccess(nameRef(recordLocal(t.agg.name)), "id")),
      ];
      // Return type `<Agg> id` (a create yields the new id, not a response).
      return commandHandler(targetHandlerName(t), params, body, { returnType: idRef(t.agg.name) });
    }
    case "getById": {
      // The canonical get-by-id read: load the aggregate the query's `id`
      // names and return it as `<Agg>Response`.
      const params = [recordParam(t)];
      const body = [
        loadById(t.agg.name, t.repo.name, QUERY),
        returnStmt(nameRef(recordLocal(t.agg.name))),
      ];
      // Return type is the aggregate's response record.
      return queryHandler(targetHandlerName(t), params, namedType(`${t.agg.name}Response`), body);
    }
    case "destroy": {
      // The canonical hard-delete: load one aggregate by id, then remove it.
      // `<Repo>.remove(<agg>)` lowers to a first-class `repo-delete` handler
      // statement (every domain-logic backend renders it to its own repository
      // delete verb).  A void commandHandler — there is nothing meaningful to
      // return after a delete (the entity is gone; `return <agg>.id` would read a
      // just-removed row), so the handler yields no value, exactly like a
      // fire-and-forget `operation` commandHandler.
      const params = [recordParam(t)];
      const body = [
        // `let <agg> = <Repo>.get(cmd.id)`
        loadById(t.agg.name, t.repo.name, CMD),
        // `<Repo>.remove(<agg>)` — a repo-delete statement.
        removeRow(t.agg.name, t.repo.name, recordLocal(t.agg.name)),
      ];
      return commandHandler(targetHandlerName(t), params, body);
    }
  }
}

/** The parameter a write handler names its command record by. */
const CMD = "cmd";
/** The parameter a read handler names its query record by. */
const QUERY = "query";

/** A target handler's one parameter: its request record
 * (`cmd: CancelOrder`, `query: GetOrderById`). */
function recordParam(t: HandlerTarget) {
  return param(t.kind === "getById" ? QUERY : CMD, namedType(targetRecordName(t)));
}

/** `let <agg> = <Agg>.get(<record>.id)` — load the aggregate a record addresses.  A row
 *  `deleted` stands for is behind the soft-delete filter: `… ignoring softDeletable`. */
function loadById(aggName: string, repoName: string, record: string, deleted = false) {
  return letStmt(
    recordLocal(aggName),
    memberAccess(rowsOf(aggName, repoName), repoOpVerb("load"), {
      call: true,
      args: [memberAccess(nameRef(record), ID_PARAM)],
      ...(deleted ? { ignoring: [SOFT_DELETABLE] } : {}),
    }),
  );
}
