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
// Under a `tenancy by` system the aggregate is tenant-owned, exactly as
// `with tenantOwned` would make it: an internal `tenantId` (the row's tenant)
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
  nameRef,
  operation,
  primType,
  response,
  thisRef,
} from "../macros/api/index.js";
import type { BuiltinAggregate, BuiltinField } from "../util/builtin-aggregates.js";
import { CAPABILITIES_TAG, FILTER_ORIGIN_TAG } from "../util/capability-tag.js";
import { ORG_CONTEXT_ACCESSOR, ORG_CONTEXT_ORG } from "../util/principal.js";
import { wire } from "./builtin-parse.js";
import {
  type Aggregate,
  type BoundedContext,
  isChannel,
  isPayloadDecl,
  isSystem,
  isTenancyDecl,
  type Repository,
  type TypeRef,
} from "./generated/ast.js";

/** The capability a tenant-owned built-in mirrors. */
const TENANT_OWNED = "tenantOwned";
/** The field that capability contributes. */
const TENANT_ID = "tenantId";

/** Does `ctx` declare a durable channel, and so own an outbox? */
export function declaresDurableChannel(ctx: BoundedContext): boolean {
  // A carried `command` record parks in the broker's dead letters, not in the
  // context's outbox: only a carried event makes the channel's rows the
  // context's dead letters.  Names are compared as written — this runs while
  // references link.
  const records = new Set(ctx.members.filter(isPayloadDecl).map((p) => p.name));
  return ctx.members.some(
    (m) =>
      isChannel(m) &&
      (m.retention === "log" || m.retention === "work") &&
      m.carries.some((c) => !records.has(c.$refText)),
  );
}

/** Does the system around `ctx` declare `tenancy by`? */
export function underTenancy(ctx: BoundedContext): boolean {
  const sys = AstUtils.getContainerOfType(ctx, isSystem);
  return !!sys?.members.some(isTenancyDecl);
}

function typeOf(f: BuiltinField): TypeRef {
  return primType(f.type as Parameters<typeof primType>[0], { optional: f.optional });
}

/** The declarations of `b`, tenant-owned or not, built fresh. */
export function builtinAggregateMembers(b: BuiltinAggregate, tenant: boolean): AstNode[] {
  const fields = b.fields.map((f) => field(f.name, typeOf(f)));
  const members: AstNode[] = [...fields, ...b.operations.map((o) => operation(o.name, [], []))];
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
  if (tenant) (agg as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] = [TENANT_OWNED];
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
