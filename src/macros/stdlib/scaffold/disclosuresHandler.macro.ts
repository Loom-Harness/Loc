import {
  AUDIT_ENTRIES,
  AUDIT_ENTRY_AGGREGATE,
  AUDIT_ENTRY_RESPONSE,
} from "../../../util/builtin-type-names.js";
import { repoOpVerb } from "../../../util/repository-contract.js";
import type { Aggregate, BoundedContext, Expression } from "../../api/index.js";
import {
  binaryExpr,
  callExpr,
  criterionDecl,
  defineMacro,
  field,
  letStmt,
  memberAccess,
  namedType,
  nameRef,
  param,
  primType,
  query,
  queryHandler,
  returnStmt,
  stringLit,
} from "../../api/index.js";
import {
  DISCLOSURES_ROW_PARAM,
  disclosuresCriterionName,
  disclosuresHandlerName,
} from "./_disclosures-shared.js";
import { QUERY_PARAM, queryRecordName } from "./_handlers-shared.js";

/** `has disclosuresHandler(of: X)` for an aggregate X: the entries of the built-in audit store
 *  that are not changes (`read` and `disclosure`) for one row, as a paged read.
 *
 *   context Shop has disclosuresHandler(of: Order) { … }
 *
 *   ↓ Shop gains
 *
 *   criterion DisclosuresOfOrder(row: string) of AuditEntry =
 *     targetType == "Order" and targetId == row and kind != change
 *   query ListOrderDisclosuresQuery { row: string }
 *   queryHandler ListOrderDisclosures(query: ListOrderDisclosuresQuery): AuditEntryResponse paged {
 *     let result = AuditEntries.all(DisclosuresOfOrder(query.row))
 *     return result
 *   }
 *
 *  The trail is gated like every read of the audit store
 *  (`policy { read AuditEntry requires … }`).  Pairs with
 *  `disclosuresRoute`, which mounts `GET /orders/disclosures?row=<id>`. */
export default defineMacro({
  name: "disclosuresHandler",
  target: "context",
  apiVersion: 1,
  description:
    "Reads the non-change entries (reads and disclosures) of the built-in audit store for one " +
    "row of an aggregate: a criterion over AuditEntry, a query record and a paged queryHandler.",
  params: {
    of: { kind: "ref", of: "Aggregate" },
  },
  expand({ target, args }) {
    const ctx = target as BoundedContext;
    const agg = args.of as Aggregate;
    if (!(ctx.members ?? []).includes(agg as never))
      throw new Error(`disclosuresHandler: '${agg.name}' is not an aggregate of '${ctx.name}'`);
    const criterionName = disclosuresCriterionName(agg.name);
    const handlerName = disclosuresHandlerName(agg.name);
    const recordName = queryRecordName(handlerName);
    const row = DISCLOSURES_ROW_PARAM;
    const match = (name: string, value: Expression) =>
      binaryExpr(nameRef(name), "==", value) as Expression;
    const body = binaryExpr(
      binaryExpr(match("targetType", stringLit(agg.name)), "and", match("targetId", nameRef(row))),
      "and",
      binaryExpr(nameRef("kind"), "!=", nameRef("change")),
    );
    return [
      criterionDecl(
        criterionName,
        [param(row, primType("string"))],
        primType(AUDIT_ENTRY_AGGREGATE),
        body,
      ),
      query(recordName, [field(row, primType("string"))]),
      queryHandler(
        handlerName,
        [param(QUERY_PARAM, namedType(recordName))],
        namedType(AUDIT_ENTRY_RESPONSE, { paged: true }),
        [
          letStmt(
            "result",
            memberAccess(nameRef(AUDIT_ENTRIES), repoOpVerb("select-many"), {
              call: true,
              args: [
                callExpr(criterionName, [
                  { value: memberAccess(nameRef(QUERY_PARAM), row) as Expression },
                ]),
              ],
            }),
          ),
          returnStmt(nameRef("result")),
        ],
      ),
    ];
  },
});
