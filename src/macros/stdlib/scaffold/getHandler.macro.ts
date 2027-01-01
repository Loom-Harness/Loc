import { declaredShapeOf } from "../../../language/binding-layout.js";
import { isProperty, isRepository, type Statement } from "../../../language/generated/ast.js";
import { writtenFrom } from "../../../language/macro-origin.js";
import { FIND_ABSENT_DETAIL, repoOpVerb } from "../../../util/repository-contract.js";
import type { Aggregate, BoundedContext, Expression, } from "../../api/index.js";
import {
  callExpr,
  cloneTypeRef,
  defineMacro,
  field,
  ifLetStmt,
  letStmt,
  memberAccess,
  namedType,
  nameRef,
  notFoundStmt,
  param,
  query,
  queryHandler,
  requiresStmt,
  returnStmt,
  rowsOf,
  targetFields,
} from "../../api/index.js";
import { fieldsFromParams } from "./_contracts-shared.js";
import { getHandlerName, getReadSource } from "./_get-shared.js";
import { QUERY_PARAM, queryRecordName, recordLocal } from "./_handlers-shared.js";

/** Expose a single-row read on the wire — the twin of `pagedHandler` for one
 *  row.  The read is a `criterion` (its first match) or a declared `unique (…)`
 *  key of an aggregate:
 *
 *   context Shop has getHandler(of: ByCode) { … }                 // a criterion
 *   context Shop has getHandler(of: Order, key: "code") { … }     // a unique key
 *   context Shop has getHandler(of: ByCode, requires: Clerks) { … }
 *
 *   ↓ Shop gains
 *
 *   query GetOrderByCode { code: string }
 *   queryHandler GetOrderByCode(query: GetOrderByCode): Order {
 *     requires Clerks()
 *     if let order = Orders.find(ByCode(query.code)) {
 *       return order
 *     } else {
 *       notFound "not_found"
 *     }
 *   }
 *
 *   // the key form reads the key itself — `getBy` answers the 404 on a miss:
 *   queryHandler GetOrderByCode(query: GetOrderByCode): Order {
 *     let order = Orders.getBy(code: query.code)
 *     return order
 *   }
 *
 *  The handler returns the aggregate's wire shape and a miss answers 404, which
 *  is what a declared repository `find` route answered; the context's read gate
 *  (`policy { read Order requires … }`) guards the read as it guards every
 *  handler that reads the aggregate (enrichment, `applyHandlerReadGates`).
 *  `getRoute` mounts
 *  it on the URL that find had (`GET /orders/by_code?code=…`), so a client of
 *  the find keeps its URL.  The read's params (the key's columns) become the
 *  record's fields, each typed as declared.  `requires:` names a parameterless
 *  function-form `policy`, spliced as the first body statement — the
 *  `pagedHandler(requires:)` rule. */
export default defineMacro({
  name: "getHandler",
  target: "context",
  apiVersion: 1,
  description:
    "Exposes a single-row read — a criterion's first match, or a unique key's row — as a " +
    "queryHandler answering the aggregate or 404; `requires: <Policy>` gates it.",
  params: {
    of: { kind: "ref", of: ["Criterion", "Aggregate"] },
    key: { kind: "string", default: "" },
    requires: { kind: "ref", of: "Policy", optional: true },
  },
  expand({ target, args }) {
    const ctx = target as BoundedContext;
    const src = getReadSource(args.of, args.key, "getHandler");
    // The repository that reads the row — the one whose aggregate ref matches
    // the read's target.  No repo → nothing to read through, so the macro emits
    // nothing (mirrors `getRoute`, whose route then names no handler).
    const repo = (ctx.members ?? [])
      .filter(isRepository)
      .find((r) => r.aggregate?.$refText === src.aggName);
    if (!repo) return [];
    // An event-log or document aggregate has no generated single-row query
    // read for a handler body on every backend; refuse it rather than emit a
    // handler that cannot run.
    const agg = (ctx.members ?? []).find(
      (m): m is Aggregate => m.$type === "Aggregate" && m.name === src.aggName,
    );
    if (agg && (agg.persistedAs === "eventLog" || declaredShapeOf(agg) === "document")) {
      throw new Error(
        `getHandler: '${src.aggName}' is ${agg.persistedAs === "eventLog" ? "persistedAs: eventLog" : "shape: document"}, ` +
          "and a handler's single-row read over it is not generated on every backend yet — keep its declared find",
      );
    }
    const policy = args.requires as { name?: string; params?: readonly unknown[] } | undefined;
    if (policy && (policy.params?.length ?? 0) > 0) {
      throw new Error(
        `requires: policy '${policy.name}' takes ${policy.params?.length} parameter(s); ` +
          "getHandler can only call a parameterless policy — wrap it in one " +
          "(`policy Gate(): bool = " +
          `${policy.name}(...)\`)`,
      );
    }
    // The macro's own `requires:` only.  The aggregate's read gate
    // (`policy { read <Agg> requires … }`) is not spliced here: enrichment puts
    // it ahead of every handler body that reads the aggregate
    // (`applyHandlerReadGates`), hand-written handlers included.
    const gate = policy?.name ? [requiresStmt(callExpr(policy.name, []))] : [];

    // The handler takes one query record, named like the handler, whose fields are
    // the read's inputs; each reads back as `query.<field>`.
    const handlerName = getHandlerName(src);
    const recordName = queryRecordName(handlerName);
    const fromQuery = (name: string) => memberAccess(nameRef(QUERY_PARAM), name) as Expression;
    let fields: ReturnType<typeof field>[];
    let read: Statement[];
    const local = recordLocal(src.aggName);
    if (src.kind === "criterion") {
      // The criterion's declared params → the record's fields, cloned through
      // the factories so a `Money` / `X id` type keeps its resolved type.
      const critParams = src.criterion.params.filter((p) => p.type != null);
      fields = fieldsFromParams(critParams);
      const lookup = memberAccess(
        rowsOf(src.aggName, repo.name),
        repoOpVerb("select-one", "criterion"),
        {
          call: true,
          args: [
            callExpr(
              src.criterion.name,
              critParams.map((p) => ({ value: fromQuery(p.name) })),
            ),
          ],
        },
      );
      // The miss answers the find-absence token (RS-27), the `detail` the
      // declared find's route answered — and the key form's `getBy` answers.
      read = [
        ifLetStmt(local, lookup, [returnStmt(nameRef(local))], [notFoundStmt(FIND_ABSENT_DETAIL)]),
      ];
    } else {
      const declared = new Map(targetFields(src.aggregate).map((f) => [f.name, f]));
      fields = src.columns.map((c) => {
        const f = declared.get(c);
        if (!f || !isProperty(f))
          throw new Error(
            `getHandler(of: ${src.aggName}, key: …): '${c}' is not a field of '${src.aggName}'`,
          );
        // An absent value names no row, so the key is required, also where the
        // field is optional.
        const type = cloneTypeRef(f.type);
        type.optional = false;
        return writtenFrom(field(c, type), f);
      });
      read = [
        letStmt(
          local,
          memberAccess(rowsOf(src.aggName, repo.name), repoOpVerb("load-by-key", "key"), {
            call: true,
            namedArgs: src.columns.map((c) => ({ name: c, value: fromQuery(c) })),
          }),
        ),
        returnStmt(nameRef(local)),
      ];
    }
    return [
      query(recordName, fields),
      queryHandler(
        handlerName,
        [param(QUERY_PARAM, namedType(recordName))],
        namedType(src.aggName),
        [...gate, ...read],
      ),
    ];
  },
});
