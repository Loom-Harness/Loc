// The registry's search (docs/tenancy.md → "Searching the registry"): where
// the tenancy binds a membership, the `tenancy using <Registry>` block writes
// it beside the registry as real AST, so `unfold` ejects it.

import {
  type Aggregate,
  type Expression,
  isBoundedContext,
  isPrimitiveType,
  type Property,
} from "../../language/generated/ast.js";
import { plural } from "../../util/naming.js";
import {
  criterionDecl,
  field,
  letStmt,
  memberAccess,
  namedType,
  nameRef,
  not,
  param,
  primType,
  query,
  queryHandler,
  requiresStmt,
  returnStmt,
  thisRef,
} from "../api/factories.js";
import { binaryExpr, callExpr, stringLit } from "../api/ui-factories.js";

/** The search field of `Search<Registries>`. */
const SEARCH_FIELD = "q";

/** Where the tenancy binds a membership, the registry's search, which a tenant
 *  switcher's support section reads beside the caller's memberships instead
 *  of the full list:
 *
 *    query SearchOrgs { q: string? }
 *    criterion SearchOrgsMatch(q: string) of Org =
 *      this.name.toLower().contains(q.toLower()) || …
 *    queryHandler SearchOrgs(query: SearchOrgs): Org paged {
 *      requires !currentUser.isSystem
 *      let result = Org.all(SearchOrgsMatch(query.q ?? ""))
 *      return result
 *    }
 *
 *  `q` matches, ignoring case, a substring of any of the registry's own
 *  required `string` fields; an absent `q` matches every row.  The read runs
 *  under the registry's read rules, so a caller pages through the tenants it may
 *  read and no others.  A registry with no such field gets no search, and a
 *  context member already named `Search<Registries>` or `Search<Registries>Match`
 *  (the text `unfold` ejects) is the author's, so nothing is written. */
export function writeRegistrySearch(agg: Aggregate): void {
  const ctx = agg.$container;
  if (!isBoundedContext(ctx)) return;
  const name = `Search${plural(agg.name)}`;
  const match = `${name}Match`;
  if (ctx.members.some((m) => "name" in m && (m.name === name || m.name === match))) return;
  const fields = agg.members.filter(
    (m): m is Property =>
      m.$type === "Property" &&
      isPrimitiveType((m as Property).type?.base) &&
      ((m as Property).type.base as { name?: string }).name === "string" &&
      !(m as Property).type.optional &&
      !(m as Property).type.array,
  );
  if (fields.length === 0) return;
  const lowered = (e: Expression) =>
    memberAccess(memberAccess(e, "toLower", { call: true }), "contains", {
      call: true,
      args: [memberAccess(nameRef(SEARCH_FIELD), "toLower", { call: true })],
    });
  const tests = fields.map((f) => lowered(memberAccess(thisRef(), f.name)));
  const body = tests.slice(1).reduce<Expression>((acc, t) => binaryExpr(acc, "||", t), tests[0]);
  const criterion = criterionDecl(match, [param(SEARCH_FIELD, primType("string"))], agg.name, body);
  const record = query(name, [field(SEARCH_FIELD, primType("string", { optional: true }))]);
  const read = memberAccess(nameRef(agg.name), "all", {
    call: true,
    args: [
      callExpr(match, [
        {
          value: binaryExpr(memberAccess(nameRef("query"), SEARCH_FIELD), "??", stringLit("")),
        },
      ]),
    ],
  });
  const handler = queryHandler(
    name,
    [param("query", namedType(name))],
    namedType(agg.name, { paged: true }),
    [
      // Any signed-in caller; which orgs the caller sees is the registry's read rules.
      requiresStmt(not(memberAccess(nameRef("currentUser"), "isSystem"))),
      letStmt("result", read),
      returnStmt(nameRef("result")),
    ],
  );
  for (const node of [record, criterion, handler]) {
    Object.assign(node, {
      $container: ctx,
      $containerProperty: "members",
      $containerIndex: ctx.members.length,
    });
    (ctx.members as unknown[]).push(node);
  }
}
