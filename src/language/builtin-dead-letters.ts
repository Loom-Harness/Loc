// The built-in dead-letter library (one of the built-in libraries,
// `builtin-libraries.ts`).  A context that declares a durable channel
// (`retention: log` or `work`) owns an outbox whose parked rows are its dead
// letters, and sees, built from `DEAD_LETTER_AGGREGATE`
// (`src/util/builtin-aggregates.ts`):
//
//   aggregate DeadLetter {
//     type: string  destination: string?  payload: json  attempts: int
//     error: string?  occurredAt: datetime  deadAt: datetime
//     operation retry()
//     operation discard()
//   }
//   repository DeadLetters for DeadLetter
//   response DeadLetterResponse { …the same fields… }
//
// Under a system with a tenancy the aggregate is tenant-owned, exactly as
// `is tenantOwned` would make it: an internal `tenantId` (the row's tenant)
// and the tenant floor `this.tenantId == organizationContext.org`.
//
// None of this is Loom source.  The operations' bodies are empty because their
// effect is the runtime's, and the rows are the relay's: nothing here can be
// unfolded, and Loom code never writes one (`loom.builtin-readonly`).

import type { AstNode, Reference } from "langium";
import { AstUtils } from "langium";
import { mkAst } from "../macros/api/_mk.js";
import {
  aggregate,
  binaryExpr,
  contextFilter,
  field,
  memberAccess,
  namedType,
  nameRef,
  operation,
  primType,
  response,
  thisRef,
} from "../macros/api/index.js";
import { appendOnlyMembers } from "../macros/prelude.js";
import type { BuiltinAggregate, BuiltinField } from "../util/builtin-aggregates.js";
import { CAPABILITIES_TAG, FILTER_ORIGIN_TAG } from "../util/capability-tag.js";
import { ORG_CONTEXT_ACCESSOR, ORG_CONTEXT_ORG } from "../util/principal.js";
import { wire } from "./builtin-parse.js";
import {
  type Aggregate,
  type BoundedContext,
  isChannel,
  isSystem,
  type Repository,
  type TypeRef,
} from "./generated/ast.js";
import { tenancyDecls, tenancyOf } from "./tenancy-scope.js";

/** The capability a tenant-owned built-in mirrors. */
const TENANT_OWNED = "tenantOwned";
/** The capability that makes a built-in's rows write-once. */
const APPEND_ONLY = "appendOnly";
/** The field that capability contributes. */
const TENANT_ID = "tenantId";

/** Does `ctx` declare a durable channel, and so own an outbox? */
export function declaresDurableChannel(ctx: BoundedContext): boolean {
  return ctx.members.some((m) => isChannel(m) && (m.retention === "log" || m.retention === "work"));
}

/** Does `ctx` belong to a tenancy?  With one in the system every context does. */
export function underTenancy(ctx: BoundedContext): boolean {
  const sys = AstUtils.getContainerOfType(ctx, isSystem);
  return tenancyOf(ctx, tenancyDecls(sys?.members ?? [])) !== undefined;
}

function typeOf(f: BuiltinField): TypeRef {
  if (f.type === "enum") return namedType(f.enumName as string, { optional: f.optional });
  return primType(f.type as Parameters<typeof primType>[0], { optional: f.optional });
}

/** The declarations of `b`, tenant-owned or not, built fresh. */
export function builtinAggregateMembers(b: BuiltinAggregate, tenant: boolean): AstNode[] {
  const fields = b.fields.map((f) => field(f.name, typeOf(f)));
  const members: AstNode[] = [...fields, ...b.operations.map((o) => operation(o.name, [], []))];
  if (b.capabilities.includes(APPEND_ONLY)) members.push(...appendOnlyMembers());
  if (tenant) {
    members.unshift(field(TENANT_ID, primType("string"), { access: "internal" }));
    const filter = contextFilter(
      binaryExpr(
        memberAccess(thisRef(), TENANT_ID),
        "==",
        memberAccess(nameRef(ORG_CONTEXT_ACCESSOR), ORG_CONTEXT_ORG),
      ),
    );
    (filter as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG] = TENANT_OWNED;
    members.push(filter);
  }
  const agg = wire(aggregate(b.name, members as Aggregate["members"]));
  const capabilities = [...b.capabilities, ...(tenant ? [TENANT_OWNED] : [])];
  if (capabilities.length > 0)
    (agg as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] = capabilities;
  const repo = mkAst<Repository>({
    $type: "Repository",
    name: b.repository,
    aggregate: { $refText: b.name, ref: agg } satisfies Reference<Aggregate>,
  } as never);
  const record = wire(
    response(
      b.response,
      b.fields.map((f) => field(f.name, typeOf(f))),
    ),
  );
  return [agg, repo, record];
}
