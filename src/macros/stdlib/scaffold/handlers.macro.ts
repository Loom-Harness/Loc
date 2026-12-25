import { isPatchOperation } from "../../../language/patch-stmt.js";
import { EVENT_STREAM_VERB, eventStreamUnionName } from "../../../util/event-stream.js";
import { repoOpVerb } from "../../../util/repository-contract.js";
import type { BoundedContext } from "../../api/index.js";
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
  payload,
  primType,
  query,
  queryHandler,
  response,
  returnStmt,
} from "../../api/index.js";
import { contractRecords, idField } from "./_contracts-shared.js";
import {
  CAN_RESULT,
  canHandlerName,
  canRecordName,
  carriesError,
  createRequestMembers,
  errorNames,
  eventStreamHandlerName,
  eventStreamReadTargets,
  type HandlerTarget,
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
 *   queryHandler   GetOrderById(id: Order id): OrderResponse  { let order = Orders.get(id)  return order }
 *   queryHandler   ByStatusOrder(query: ByStatusOrderQuery): OrderResponse[] { let result = Orders.byStatus(query.status)  return result }
 *   commandHandler CreateOrder(cmd: CreateOrder): Order id {
 *     let order = Order.create(code: cmd.code, status: cmd.status)
 *     return order.id
 *   }
 *   commandHandler CancelOrder(id: Order id) {        // cmd omitted — cancel has no params
 *     let order = Orders.get(id)
 *     order.cancel()
 *   }
 *   queryHandler   ListOrders(): Order paged { let result = Orders.all()  return result }
 *   queryHandler   canShipOrder(id: Order id): CanResult {   // `ship` has a `when`
 *     let order = Orders.get(id)
 *     return CanResult { allowed: can order.ship() }
 *   }
 *
 * A permission query answers whether an operation would run now (its gates,
 * in ladder order).  It is scaffolded for every public operation with a `when`
 * guard none of whose gates reads a parameter; `payload CanResult { allowed: bool }`
 * is spliced once per context that serves one, unless the context declares
 * its own.
 * The list handler pages every row through the aggregate's own list read (the
 * one the derived `GET /<aggs>` runs); `routes` does not route it, since
 * that derived route still serves the list.
 *
 * Each handler now consumes the `command`/`query` contract record `_contracts-
 * shared` splices alongside it (the two derive their field sets from the same
 * source, so a handler body's `cmd.<field>` / `query.<field>` always names a
 * record field).  A single record param per handler; a path-param id stays a
 * SEPARATE handler param (a route `{id}` can't live in a body record), and
 * an empty command record (op with no params, destroy) is omitted entirely.
 * Read handlers (getById / find over the aggregate) declare a `<Agg>Response`
 * return — the wire is already that shape (transport projects the entity), so
 * the declaration only aligns with reality.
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
  expand({ target, error, facts }) {
    const ctx = target as BoundedContext;
    // A name an authored declaration holds is never taken over silently: the
    // scaffold refuses it, leaves that declaration its name and emits nothing
    // else under it.
    const taken = new Set<string>();
    for (const { name, message } of scaffoldNameTakenMessages(ctx)) {
      taken.add(name);
      error?.("loom.scaffold-name-taken", message);
    }
    // Contract records FIRST (readable `unfold` output: the API contract, then
    // the handlers that realise it), then the handlers.  The records are
    // additive + inert in PR1 — no handler references them yet, so generation is
    // byte-identical with vs without them.
    const errors = errorNames(ctx);
    // A read that takes no input still takes its own record, an empty one: a
    // route sends a record, so every handler has one.
    const emptyRecords: ReturnType<typeof query>[] = [];
    const noInput = (handler: string) => {
      emptyRecords.push(query(queryRecordName(handler), []));
      return [param(QUERY, namedType(queryRecordName(handler)))];
    };
    const handlers = handlerTargets(ctx).map((t) => buildHandler(t, errors));
    const lists = listReadTargets(ctx)
      .filter(({ agg }) => !taken.has(listHandlerName(agg)))
      .map(({ agg, repo }) =>
        queryHandler(
          listHandlerName(agg),
          noInput(listHandlerName(agg)),
          namedType(agg.name, { paged: true }),
          [
            letStmt(
              "result",
              memberAccess(nameRef(repo.name), repoOpVerb("select-many"), { call: true, args: [] }),
            ),
            returnStmt(nameRef("result")),
          ],
        ),
      );
    const unpagedLists = unpagedListTargets(ctx)
      .filter(({ agg }) => !taken.has(listHandlerName(agg)))
      .map(({ agg, repo }) =>
        queryHandler(
          listHandlerName(agg),
          noInput(listHandlerName(agg)),
          namedType(`${agg.name}Response`, { array: true }),
          [
            letStmt(
              "result",
              memberAccess(nameRef(repo.name), repoOpVerb("select-many"), { call: true, args: [] }),
            ),
            returnStmt(nameRef("result")),
          ],
        ),
      );
    const canTargets = permissionQueryTargets(ctx).filter(
      ({ agg, op }) =>
        !taken.has(canHandlerName(op.name, agg.name)) &&
        !taken.has(canRecordName(op.name, agg.name)),
    );
    const canRecords = canTargets.map(({ agg, op }) =>
      query(canRecordName(op.name, agg.name), [idField(agg.name)]),
    );
    const cans = canTargets.map(({ agg, repo, op }) =>
      queryHandler(
        canHandlerName(op.name, agg.name),
        [param(QUERY, namedType(canRecordName(op.name, agg.name)))],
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
            memberAccess(nameRef(repo.name), "history", {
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
      ({ agg }) => !taken.has(eventStreamHandlerName(agg.name)),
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
            memberAccess(nameRef(repo.name), EVENT_STREAM_VERB, {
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
      ({ handler, params }) =>
        !taken.has(handler) && (params.length === 0 || !taken.has(queryRecordName(handler))),
    );
    const queryTimeRecords = queryTimeReads
      .filter(({ params }) => params.length > 0)
      .map(({ handler, params }) =>
        query(
          queryRecordName(handler),
          params.map((p) => field(p.name, cloneTypeRef(p.type))),
        ),
      );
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
    const canRecord =
      cans.length > 0 && !taken.has(CAN_RESULT)
        ? [payload(CAN_RESULT, [field("allowed", primType("bool"))])]
        : [];
    return [
      ...contractRecords(ctx, taken),
      ...canRecord,
      ...canRecords,
      ...historyRecords,
      ...streamRecords,
      ...projectionRecords,
      ...instanceRecords,
      ...queryTimeRecords,
      ...emptyRecords,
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

/** Build the `commandHandler` / `queryHandler` AST for one target.  Each
 * handler takes a SINGLE `command`/`query` record param (the contract record
 * `_contracts-shared` splices alongside it) and references its fields as
 * `cmd.<field>` / `query.<field>`; a path-param id rides as a separate handler
 * param, and an empty record is omitted.  The body shape otherwise mirrors the
 * hand-written handler — the same IR the equivalent explicit source lowers to. */
function buildHandler(t: HandlerTarget, errors: ReadonlySet<string>) {
  switch (t.kind) {
    case "operation": {
      const opParams = t.op.params.filter((p) => p.type != null);
      // `(cmd: <Op><Agg>)` — the record carries the `id` and the op's
      // own params.
      const params = [recordParam(t)];
      // `let <agg> = <Repo>.get(cmd.id)`
      const load = loadById(t.agg.name, t.repo.name, CMD);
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
        callStmt([t.repo.name, repoOpVerb("remove")], [nameRef(recordLocal(t.agg.name))]),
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

/** `let <agg> = <Repo>.get(<record>.id)` — load the aggregate a record addresses. */
function loadById(aggName: string, repoName: string, record: string) {
  return letStmt(
    recordLocal(aggName),
    memberAccess(nameRef(repoName), repoOpVerb("load"), {
      call: true,
      args: [memberAccess(nameRef(record), ID_PARAM)],
    }),
  );
}
