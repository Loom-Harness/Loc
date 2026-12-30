// The built-in dead-letter library (one of the built-in libraries,
// `builtin-libraries.ts`).  A context that declares a durable channel
// (`retention: log` or `work`), or that has a listener and a `policy` line on
// `DeadLetter`, owns an outbox whose parked rows are its dead letters, and sees, built
// from `DEAD_LETTER_AGGREGATE`
// (`src/util/builtin-aggregates.ts`):
//
//   aggregate DeadLetter {
//     type: string  destination: string?  payload: json  attempts: int
//     error: string?  occurredAt: datetime  deadAt: datetime
//     operation retry()
//     operation discard()
//   }
//   repository DeadLetterRepository for DeadLetter
//   response DeadLetterResponse { …the same fields… }
//
// Under a system with a tenancy the aggregate is tenant-owned, exactly as
// `is tenantOwned` would make it: an internal `tenant` (the row's tenant)
// and the tenant floor `this.tenant == currentTenant`.
//
// None of this is Loom source.  The operations' bodies are empty because their
// effect is the runtime's, and the rows are the relay's: nothing here can be
// unfolded, and Loom code never writes one (`loom.builtin-readonly`).

import type { AstNode, Reference } from "langium";
import { mkAst } from "../macros/api/_mk.js";
import {
  aggregate,
  binaryExpr,
  contextFilter,
  field,
  idRef,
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
import { DEAD_LETTER } from "../util/builtin-type-names.js";
import { CAPABILITIES_TAG, FILTER_ORIGIN_TAG } from "../util/capability-tag.js";
import { CURRENT_TENANT_ACCESSOR } from "../util/principal.js";
import { TENANT_FIELD } from "../util/tenant-names.js";
import { wire } from "./builtin-parse.js";
import { projectSystemMembers } from "./composed-roots.js";
import {
  type Aggregate,
  type BoundedContext,
  isChannel,
  isOnDecl,
  isPolicyDecl,
  isProjection,
  isProjectionOn,
  isWorkflow,
  isWorkflowCreateDecl,
  type Repository,
  type TypeRef,
} from "./generated/ast.js";
import { tenancyDecls, tenancyOf } from "./tenancy-scope.js";

/** The capability a tenant-owned built-in mirrors. */
const TENANT_OWNED = "tenantOwned";
/** The capability that makes a built-in's rows write-once. */
const APPEND_ONLY = "appendOnly";

/** Does `ctx` see `DeadLetter`?  Where it declares a durable channel, always.  Where its
 *  deliveries are only those its listeners are owed, once a `policy` line names it: the
 *  aggregate is closed until one does.  That something can park there is a fact of the
 *  whole system (`loom.policy-unknown-aggregate#nothing-parks`). */
export function usesDeadLetters(ctx: BoundedContext): boolean {
  return (
    ctx.members.some((m) => isChannel(m) && (m.retention === "log" || m.retention === "work")) ||
    (ctx.members.some(gatesDeadLetter) && ctx.members.some(listens))
  );
}

const gatesDeadLetter = (m: AstNode): boolean =>
  isPolicyDecl(m) && m.rules.some((r) => r.gate !== undefined && r.target === DEAD_LETTER);

/** Has `m` a listener?  A `create` hears an event where its one parameter is one. */
const listens = (m: AstNode): boolean =>
  (isProjection(m) && m.members.some(isProjectionOn)) ||
  (isWorkflow(m) &&
    m.members.some((x) => isOnDecl(x) || (isWorkflowCreateDecl(x) && x.correlation !== undefined)));

/** Does `ctx` belong to a tenancy?  With one in the project every context does. */
export function underTenancy(ctx: BoundedContext): boolean {
  return tenancyOf(ctx, tenancyDecls(projectSystemMembers(ctx))) !== undefined;
}

function typeOf(f: BuiltinField): TypeRef {
  if (f.type === "enum") return namedType(f.enumName as string, { optional: f.optional });
  return primType(f.type as Parameters<typeof primType>[0], { optional: f.optional });
}

/** The declarations of `b`, built fresh: tenant data of `registry`'s tenants, or
 *  without one the data of no tenant.  A runtime record can be about something no
 *  tenant owns, so its `tenant` may be missing; no tenant reads that row. */
export function builtinAggregateMembers(b: BuiltinAggregate, registry?: string): AstNode[] {
  const tenant = registry !== undefined;
  const fields = b.fields.map((f) => field(f.name, typeOf(f)));
  const members: AstNode[] = [...fields, ...b.operations.map((o) => operation(o.name, [], []))];
  if (b.capabilities.includes(APPEND_ONLY)) members.push(...appendOnlyMembers());
  if (tenant) {
    members.unshift(
      Object.assign(
        field(TENANT_FIELD, idRef(registry, { optional: true }), { access: "internal" }),
        {
          unchecked: true,
        },
      ),
    );
    const filter = contextFilter(
      binaryExpr(memberAccess(thisRef(), TENANT_FIELD), "==", nameRef(CURRENT_TENANT_ACCESSOR)),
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
