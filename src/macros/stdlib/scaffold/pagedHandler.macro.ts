import { isRepository } from "../../../language/generated/ast.js";
import { repoOpVerb } from "../../../util/repository-contract.js";
import type { BoundedContext, Expression, TypeRef } from "../../api/index.js";
import {
  callExpr,
  cloneTypeRef,
  defineMacro,
  field,
  letStmt,
  memberAccess,
  namedType,
  nameRef,
  param,
  query,
  queryHandler,
  requiresStmt,
  returnStmt,
  rowsOf,
} from "../../api/index.js";
import { QUERY_PARAM, queryRecordName } from "./_handlers-shared.js";
import { criterionAggName, type PagedReadSource, pagedHandlerName } from "./_paged-shared.js";

/** Expose a named read as a paged, filtered list read (read-path-architecture.md,
 * "The ergonomic default").  The read stays a domain declaration — a
 * `criterion`, or a `retrieval` that bundles one with a `sort:` — and the
 * exposure is this macro: one line instead of a hand-written `query` +
 * `response` + `queryHandler` + `route` quartet.  It reads its argument's kind:
 *
 *   context Sales has pagedHandler(of: InRegion) { … }          // a criterion
 *   context Sales has pagedHandler(of: TopInRegion) { … }       // a retrieval
 *   context Sales has pagedHandler(of: TopInRegion, requires: SalesTeam) { … }
 *
 *   ↓ Sales gains
 *
 *   query ListOrderByTopInRegionQuery { rgn: string }
 *   queryHandler ListOrderByTopInRegion(query: ListOrderByTopInRegionQuery): Order paged {
 *     requires SalesTeam()
 *     let result = Orders.all(TopInRegion(query.rgn))
 *     return r
 *   }
 *
 * The handler returns the aggregate's wire shape (`Order paged`); the
 * read-rewire (M-T5.10) AUTO-PROJECTS that to `OrderResponse paged`, so no
 * `response` record is hand-rolled.  The handler takes one query record,
 * named like the handler, whose fields are the read's own params, each read back as
 * `query.<field>`; they ride the query string field by field, and `page` /
 * `pageSize` / `sort` / `dir` are route-level query params supplied by the
 * paged infra, never record fields.  A
 * retrieval's `sort:` is the page's default order (the route's `sort` defaults
 * to `""`, so an unsorted request gets it).  `requires:` names a parameterless
 * function-form `policy`, spliced as the handler's first body statement — the
 * gate lives where the exposure lives, exactly as `crud(requires:)` gates
 * the members it emits.  Pairs with `pagedRoute`, which emits the
 * matching `route` from the SAME read — a route can never target a handler this
 * macro didn't emit. */
export default defineMacro({
  name: "pagedHandler",
  target: "context",
  apiVersion: 1,
  description:
    "Exposes a criterion or retrieval as a paged queryHandler over the read-only port " +
    "(Repo.all(<read>)) — the read's params become the fields of its query record, the " +
    "aggregate's wire shape (auto-projected) its paged return; `requires: <Policy>` gates it.",
  params: {
    of: { kind: "ref", of: ["Criterion", "Retrieval"] },
    requires: { kind: "ref", of: "Policy", optional: true },
  },
  expand({ target, args }) {
    const ctx = target as BoundedContext;
    const read = args.of as PagedReadSource;
    const aggName = criterionAggName(read);
    // The repository that runs the read — the one whose aggregate ref matches
    // the read's target.  No repo → nothing to `run` through, so the macro
    // emits nothing (mirrors `pagedRoute`, which also skips).
    const repo = (ctx.members ?? [])
      .filter(isRepository)
      .find((r) => r.aggregate?.$refText === aggName);
    if (!repo) return [];
    // `requires:` resolves to the function-form `policy` itself.  A policy with
    // parameters cannot be called from here — the macro has nothing to pass —
    // so refuse it at the call site (the `crud(requires:)` rule).
    const policy = args.requires as { name?: string; params?: readonly unknown[] } | undefined;
    if (policy && (policy.params?.length ?? 0) > 0) {
      throw new Error(
        `requires: policy '${policy.name}' takes ${policy.params?.length} parameter(s); ` +
          "pagedHandler can only call a parameterless policy — wrap it in one " +
          "(`policy Gate(): bool = " +
          `${policy.name}(...)\`)`,
      );
    }

    // The read's declared params → the query record's fields, each cloned
    // through the factories so a `Money` / `X id` type keeps its resolved type
    // after splicing (a hand-rolled ref never re-links, silently → `string`).
    const handlerName = pagedHandlerName(aggName, read.name);
    const recordName = queryRecordName(handlerName);
    const readParams = read.params.filter((p) => p.type != null);
    const fields = readParams.map((p) => field(p.name, cloneTypeRef(p.type as TypeRef)));
    const fromQuery = (name: string) => memberAccess(nameRef(QUERY_PARAM), name) as Expression;
    const body = [
      // `requires <Policy>()` — the handler's authorization gate; the
      // `queryHandler` factory places it in the header.
      ...(policy?.name ? [requiresStmt(callExpr(policy.name, []))] : []),
      // `let result = <Repo>.all(<Read>(<params>))` — the read-only port.  No `page:`
      // arg: paging is route-level (query params), per retrieval.md's
      // page-is-call-only decision.
      letStmt(
        "result",
        memberAccess(rowsOf(aggName, repo.name), repoOpVerb("select-many"), {
          call: true,
          args: [
            callExpr(
              read.name,
              readParams.map((p) => ({ value: fromQuery(p.name) })),
            ),
          ],
        }),
      ),
      returnStmt(nameRef("result")),
    ];
    // Return `<Agg> paged` — the aggregate's wire shape; the read-rewire projects
    // it to `<Agg>Response paged` at the transport boundary.
    return [
      query(recordName, fields),
      queryHandler(
        handlerName,
        [param(QUERY_PARAM, namedType(recordName))],
        namedType(aggName, { paged: true }),
        body,
      ),
    ];
  },
});
