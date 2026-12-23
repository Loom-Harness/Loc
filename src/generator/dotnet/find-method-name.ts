import { queryMethodName } from "../../ir/plan/query-method.js";
import type { BoundedContextIR, RetrievalIR } from "../../ir/types/loom-ir.js";
import { DOMAIN_NAMES, DOTNET_RUNTIME } from "../_symbols/plan.js";

/** Methods every generated .NET repository declares for itself (interface and
 *  EF / Dapper implementations, public and private).  A declared find is
 *  emitted PascalCased with an `Async` suffix, so a find named `getById`
 *  would land as a second `GetByIdAsync(OrderId, CancellationToken)` — CS0111
 *  when the parameter lists match, a silent overload of the built-in when they
 *  don't.  The reserved type-name derivation reads this list too: a domain
 *  type of one of these names meets the method inside the repository. */
export const CS_REPOSITORY_BUILTIN_METHODS: ReadonlySet<string> = new Set([
  "GetByIdAsync",
  "GetByIdForWriteAsync",
  "FindManyByIdsAsync",
  "SaveAsync",
  "DeleteAsync",
  "HydrateAsync",
  "LoadRefsAsync",
  DOTNET_RUNTIME.rowMapper,
  "RowToEvent",
]);

/** The C# method name a declared repository `find` is emitted under — at its
 *  definition (repository interface + implementations) AND at every call site
 *  (query handlers, workflow / handler loads, domain-service reads, tests).
 *  PascalCase of the find name plus `Async`, escaped with a `Find` infix when it
 *  would collide with a built-in repository method, so no find name is reserved
 *  because of this backend. */
export function csFindMethodName(findName: string): string {
  const name = DOMAIN_NAMES.csharp.op(findName);
  return CS_REPOSITORY_BUILTIN_METHODS.has(`${name}Async`) ? `${name}FindAsync` : `${name}Async`;
}

/** The C# method that runs the retrieval called `retrieval` in `ctx`, without
 *  its `Async` suffix — at its definition and at every call site. */
export function csQueryMethodStem(ctx: BoundedContextIR, retrieval: string): string {
  return DOMAIN_NAMES.csharp.type(queryMethodName(ctx, retrieval));
}

/** The retrievals over `aggName`, each under the name its method carries — what
 *  a repository builder emits. */
export function csNamedRetrievals(ctx: BoundedContextIR, aggName: string): RetrievalIR[] {
  return (ctx.retrievals ?? [])
    .filter((r) => r.targetType.kind === "entity" && r.targetType.name === aggName)
    .map((r) => ({ ...r, name: csQueryMethodStem(ctx, r.name) }));
}
