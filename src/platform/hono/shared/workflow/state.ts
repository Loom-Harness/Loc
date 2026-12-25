// A workflow's stored state: the scope a run opens it under, and the values a fresh row starts at.

import { numericEncode } from "../../../../generator/_numeric/target.js";
import { tsTodayCalendarDate } from "../../../../generator/typescript/codec-spelling.js";
import { storedValueObject } from "../../../../generator/typescript/emit/value-objects.js";
import { TS_NUMERIC } from "../../../../generator/typescript/numeric-codec.js";
import { domainTypeRef } from "../../../../generator/typescript/render-module-expr.js";
import { T as TS, TT } from "../../../../generator/typescript/ts-symbols.js";
import { requiredStateFields, stateZero } from "../../../../ir/plan/index.js";
import { workflowInstanceRowScope } from "../../../../ir/plan/route-scope.js";
import type { BoundedContextIR, TypeIR, WorkflowIR } from "../../../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../../../ir/util/reachable-types.js";
import { codecStateFields } from "../workflow-store-builder.js";
import { RUN_SCOPE } from "./shared.js";

/** What started or continued an instance, as its scope states it. */
export const reactionWhy = (wf: WorkflowIR, trigger: "on" | "create", event: string): string =>
  `${event} ${trigger === "create" ? "starts" : "continues"} ${wf.name}`;

/** The tenant `user` works in: whose instances the store hands it, and whose trail
 *  the entry of an answered one belongs in. */
export function tenantOfUser(
  wf: WorkflowIR,
  user: string,
  tenantMember: string | undefined,
): string {
  if (tenantMember === undefined)
    throw new Error(`internal: workflow '${wf.name}' has scoped instances but no tenant source`);
  return `String(${user}.${tenantMember})`;
}

/** Binds the scope of whoever a body runs for, where the workflow's instances
 *  carry a tenant.  A reaction runs as the system user of the event's tenant; a
 *  sent start runs as the frame's principal, which a timer tick has none of. */
export function runScopeLines(
  wf: WorkflowIR,
  by: "request" | "send" | { readonly reaction: string },
  tenantMember: string | undefined,
  indent: string,
): string[] {
  if (!workflowInstanceRowScope(wf)) return [];
  const tenant = tenantOfUser(wf, "__user", tenantMember);
  if (typeof by === "object")
    return [
      `${indent}const __user = ${TS.systemPrincipal}();`,
      `${indent}const ${RUN_SCOPE} = ${TS.reactionScope}(__user, ${tenant}, ${JSON.stringify(by.reaction)});`,
    ];
  const user =
    by === "request"
      ? `${TS.requireCurrentUser}()`
      : `(${TS.requestContext}()?.currentUser as ${TT.User} | undefined) ?? ${TS.systemPrincipal}()`;
  return [
    `${indent}const __user = ${user};`,
    `${indent}const ${RUN_SCOPE} = ${TS.principalScope}(__user, ${tenant});`,
  ];
}

/** The object literal that allocates a fresh workflow instance: the correlation
 *  key plus a typed default for each required (non-optional) non-key saga state
 *  field, so the literal satisfies the state's type.  An optional field is
 *  omitted (a nullable column), or `null` when the state holds its domain form. */
export function allocateLiteral(
  wf: WorkflowIR,
  ctx: BoundedContextIR,
  opts: { keyExpr?: string; usingMikro?: boolean } = {},
): string {
  const corr = wf.correlationField as string;
  // `__key` on the reactor path (it binds one); the command route allocates
  // straight off the correlation param local, which is already domain-typed.
  const parts = [`${corr}: ${opts.keyExpr ?? "__key"}`];
  const required = requiredStateFields(wf);
  for (const f of required) {
    parts.push(`${f.name}: ${defaultLiteralFor(f.type, ctx)}`);
  }
  // An absent value is null in the domain form, and in the row a MikroORM state
  // is, which has every column.
  const nullable = opts.usingMikro ? (wf.stateFields ?? []) : codecStateFields(wf, ctx);
  for (const f of nullable) {
    if (f.name !== corr && !required.includes(f)) parts.push(`${f.name}: null`);
  }
  return `{ ${parts.join(", ")} }`;
}

/** A backend-zero literal for a required saga-state field, matching the
 *  in-memory state type: numeric integers and `decimal` → `0`, money → a zero
 *  `Decimal`, bool → `false`, datetime → `new Date()`, json → `{}`, everything
 *  textual (string / guid / id) → `""`, arrays → `[]`.
 *
 *  An ENUM column is the one case `""` gets wrong.  Drizzle types a pg enum as
 *  the literal union of its members, so `""` is not assignable to it and the
 *  allocate literal fails to type-check (TS2345) the moment a saga's state
 *  carries an enum — the same `.ddd` shape that used to fail earlier, at
 *  TS2304, for the unbound `<Enum>Schema` (#2864 D4).  The FIRST declared
 *  member is the zero: an enum's declaration order is its author-stated
 *  ordering, and the allocate literal is immediately overwritten by the
 *  `create` body's own assignment (`claimState := Filed`) before the row is
 *  ever saved, so this is a type-level placeholder, not a persisted default. */
function defaultLiteralFor(t: TypeIR, ctx: BoundedContextIR): string {
  const z = stateZero(t, ctx);
  switch (z.kind) {
    case "int":
    case "long":
    // The saga state holds the DOMAIN form (`workflow-store-builder.ts` decodes the row).
    case "decimal":
      return "0";
    case "money":
      return numericEncode(TS_NUMERIC, "money", "repo-read", `"0"`);
    case "bool":
      return "false";
    case "datetime":
      return "new Date()";
    case "date":
      return tsTodayCalendarDate();
    case "json":
      return "{}";
    case "array":
      return "[]";
    case "enum":
      return z.first !== undefined ? JSON.stringify(z.first) : `""`;
    case "valueobject": {
      // Built as a stored one is: a zero need not satisfy its invariants.
      const vo = findValueObjectInScope(ctx, z.name);
      const args = (vo?.fields ?? []).map((f) =>
        f.optional || f.type.kind === "optional" ? "null" : defaultLiteralFor(f.type, ctx),
      );
      return storedValueObject(vo, domainTypeRef(z.name), args.join(", "));
    }
    default:
      return `""`;
  }
}
