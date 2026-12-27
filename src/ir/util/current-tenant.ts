// The OPERATING-scope accessor (`currentTenant`) — derived facts over the
// lowered IR.
//
// Lowering rewrites `currentTenant` to the derived principal
// member `currentUser.operatingTenant` (`PRINCIPAL_OPERATING_TENANT`), so the
// accessor rides every backend's existing principal threading.  Whether a
// context — and therefore a deployable hosting it — reads the operating scope
// is a pure function of the expressions it holds, so it is DERIVED here on
// demand (never stamped on the IR): the phase-⑦ gate check
// (`tenancy-checks.ts` → `loom.tenant-context-gate-unmet`) and every backend's
// auth emitter (which emits the fail-closed switch gate only where something
// can read the switched value) ask the same question through the same walk.

import { PRINCIPAL_OPERATING_TENANT } from "../../util/principal.js";
import { TENANT_FIELD } from "../../util/tenant-names.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  SystemIR,
  TenantSourceIR,
} from "../types/loom-ir.js";
import { forEachContextExpr } from "./model-exprs.js";

/** Is `e` a lowered operating-scope read — `currentTenant`, i.e. the
 *  `operatingTenant` member of the `current-user` principal ref?  It is anchored on
 *  the switched tenant, so it needs the switch gate. */
export function isCurrentTenantRead(e: ExprIR): boolean {
  return (
    e.kind === "member" &&
    e.member === PRINCIPAL_OPERATING_TENANT &&
    e.receiver.kind === "ref" &&
    e.receiver.refKind === "current-user"
  );
}

/** `<column> == currentTenant` (either side, `==` / `!=`) where the
 *  column is an `X id` — a share's grantee tenant.  The operating tenant is the
 *  tenancy CLAIM's text, which need not parse as an id (a claim of "acme" is
 *  legal), so every query renderer compares the pair as TEXT
 *  (`<column>::text = <tenant>`): a claim that is no id matches no row instead of
 *  failing the statement's parameter cast. */
export function idColumnVsOperatingTenant(
  e: ExprIR,
): { column: ExprIR; org: ExprIR; negated: boolean } | null {
  const inner = e.kind === "paren" ? e.inner : e;
  if (inner.kind !== "binary" || (inner.op !== "==" && inner.op !== "!=")) return null;
  const isOrg = (x: ExprIR): boolean =>
    x.kind === "member" &&
    x.member === PRINCIPAL_OPERATING_TENANT &&
    x.receiver.kind === "ref" &&
    x.receiver.refKind === "current-user";
  const isIdColumn = (x: ExprIR): boolean => {
    if (x.kind !== "member") return false;
    const t = x.memberType.kind === "optional" ? x.memberType.inner : x.memberType;
    return (
      t.kind === "id" &&
      (x.receiver.kind === "this" || (x.receiver.kind === "ref" && x.receiver.refKind === "row"))
    );
  };
  const negated = inner.op === "!=";
  if (isOrg(inner.right) && isIdColumn(inner.left))
    return { column: inner.left, org: inner.right, negated };
  if (isOrg(inner.left) && isIdColumn(inner.right))
    return { column: inner.right, org: inner.left, negated };
  return null;
}

/** `<id column> == <row>.tenantId` (either side, `==` / `!=`): a link row's
 *  `other` against a tenant-owned row's tenant.  The `tenantId` column holds the
 *  tenancy claim's text, so every query renderer compares the pair as TEXT
 *  (`<id column>::text = <tenantId column>`), as it does against the operating
 *  tenant. */
export function idColumnVsTenantColumn(
  e: ExprIR,
): { column: ExprIR; tenant: ExprIR; negated: boolean } | null {
  const inner = e.kind === "paren" ? e.inner : e;
  if (inner.kind !== "binary" || (inner.op !== "==" && inner.op !== "!=")) return null;
  const onRow = (x: ExprIR & { kind: "member" }): boolean =>
    x.receiver.kind === "this" || (x.receiver.kind === "ref" && x.receiver.refKind === "row");
  const isIdColumn = (x: ExprIR): boolean => {
    if (x.kind !== "member") return false;
    const t = x.memberType.kind === "optional" ? x.memberType.inner : x.memberType;
    return t.kind === "id" && onRow(x);
  };
  const isTenantColumn = (x: ExprIR): boolean =>
    x.kind === "member" && x.member === TENANT_FIELD && onRow(x);
  const negated = inner.op === "!=";
  if (isIdColumn(inner.left) && isTenantColumn(inner.right))
    return { column: inner.left, tenant: inner.right, negated };
  if (isIdColumn(inner.right) && isTenantColumn(inner.left))
    return { column: inner.right, tenant: inner.left, negated };
  return null;
}

/** The tenancy registry's context — the context declaring the
 *  `tenancy using <Registry>` target — when the system has one. */
export function registryContextName(
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
): string | undefined {
  const name = sys.tenancy?.registryName;
  if (!name) return undefined;
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts)
      if (ctx.aggregates.some((a) => a.name === name)) return ctx.name;
  }
  return undefined;
}

/** The operating-scope facts one backend deployable emits from, derived from
 *  the contexts it hosts.
 *
 *   - `gate` — the switch gate: something in the system reads the operating
 *     scope, so the `x-tenant-context` header is consulted.  Where no
 *     deployable names a claim, a deployable without a source of its own takes
 *     no request in a tenant (it only listens): its callers have no home tenant,
 *     so the gate refuses every tenant they name.
 *   - `registry` — the registry aggregate when this deployable hosts it.  A
 *     requested tenant is admitted only when the caller can read that registry row
 *     through the registry's read scope, which needs the registry's table; a
 *     deployable without it admits the home tenant only.
 */
export interface TenantContextPlan {
  gate: boolean;
  registry?: AggregateIR;
  /** Set when the deployable's `tenant:` is a header or a path: the request
   *  names the tenant, there is no home tenant, and the gate is always on. */
  named?: Extract<TenantSourceIR, { kind: "header" | "path" }>;
}

export function tenantContextPlan(
  sys: Pick<SystemIR, "subdomains" | "tenancy" | "user">,
  hostedContextNames: readonly string[],
  source?: TenantSourceIR,
): TenantContextPlan {
  const named = sys.tenancy && source && source.kind !== "claim" ? source : undefined;
  const gate = named !== undefined || (sys.tenancy !== undefined && systemReadsTenantContext(sys));
  if (!gate) return { gate: false };
  const regCtx = registryContextName(sys);
  const registry =
    regCtx && hostedContextNames.includes(regCtx)
      ? sys.subdomains
          .flatMap((s) => s.contexts)
          .find((c) => c.name === regCtx)
          ?.aggregates.find((a) => a.name === sys.tenancy!.registryName)
      : undefined;
  return { gate, ...(registry ? { registry } : {}), ...(named ? { named } : {}) };
}

/** Does any expression in `ctx` read the operating scope?  Recomputed per
 *  call (no module-global memo — the walk is one pass over one context, and a
 *  cache would be module state the census would have to pin). */
export function contextReadsTenantContext(ctx: BoundedContextIR): boolean {
  let found = false;
  forEachContextExpr(ctx, (v) => {
    if (!found && isCurrentTenantRead(v.expr)) found = true;
  });
  return found;
}

/** Does any context of `sys` read the operating scope?  The backends key the
 *  switch gate on this: a system that never reads `currentTenant` emits
 *  byte-identically to before (the header is simply never consulted), while
 *  one that does gets the gate on EVERY backend deployable — a deployable that
 *  hosts no reading context still refuses an out-of-scope switch, which is the
 *  fail-closed direction. */
export function systemReadsTenantContext(sys: Pick<SystemIR, "subdomains">): boolean {
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) if (contextReadsTenantContext(ctx)) return true;
  }
  return false;
}
