// Tenant compares (docs/tenancy.md → "Comparing tenants").
//
// "No tenant" is a value a caller and a row can both have, and it is no tenant they
// share: a compare with the caller's tenant holds only where there is one.  The rule
// is written into the model, so the SQL of both adapters and the in-memory reads of a
// document or a stream render the same expression and none decides it:
//
//   row.org == currentTenant    currentTenant != null && row.org == currentTenant
//   row.org != currentTenant    !(row.org == currentTenant)
//
// A row filter admits only on true (`admitsOnlyOnTrue`), so there `!=` asks for a
// tenant too.  `currentTenant` is typed as present and may arrive as an argument, so a
// compare of a registry reference that can be absent with one that cannot asks for the
// first.  `test/system/tenant-compare-census.test.ts` holds every compare to this.

import { PRINCIPAL_OPERATING_TENANT } from "../../util/principal.js";
import type { ExprIR, SystemIR, TypeIR } from "../types/loom-ir.js";
import type { ClaimRead } from "../util/row-scope.js";
import { tenantField } from "../util/tenant-field.js";

/** The principal members that hold the caller's tenant in `sys`. */
export function callerTenantClaims(sys: Pick<SystemIR, "tenancy">): readonly string[] {
  if (!sys.tenancy) return [];
  const { claimField } = sys.tenancy;
  return [PRINCIPAL_OPERATING_TENANT, ...(claimField ? [claimField] : [])];
}

/** What tells the tenant compares of a system. */
export interface TenantCompares {
  /** The principal members that hold the caller's tenant.  Any caller can lack them: a
   *  token without the claim, a request that names none, the system principal of a
   *  timer or of a shared event. */
  readonly claims: ReadonlySet<string>;
  readonly registry: string;
  /** The tenant field of each aggregate (`<Context>.<Aggregate>`) whose every row has a
   *  tenant: the column is NOT NULL, so a compare with it asks for nothing.  The rows of a runtime table and of a
   *  stream can have none, and the registry's own id is the tenant's. */
  readonly owned: ReadonlyMap<string, string>;
}

const aggregateKey = (context: string, name: string): string => `${context}.${name}`;

export function tenantComparesOf(
  sys: Pick<SystemIR, "tenancy" | "subdomains">,
): TenantCompares | undefined {
  if (!sys.tenancy) return undefined;
  const owned = new Map<string, string>();
  for (const ctx of sys.subdomains.flatMap((s) => s.contexts))
    for (const agg of ctx.aggregates) {
      const key = aggregateKey(ctx.name, agg.name);
      const field = tenantField(agg);
      if (agg.name === sys.tenancy.registryName) owned.set(key, "id");
      else if (field?.type.kind === "id" && !field.optional && agg.persistedAs !== "eventLog")
        owned.set(key, field.name);
    }
  return {
    claims: new Set(callerTenantClaims(sys)),
    registry: sys.tenancy.registryName,
    owned,
  };
}

/** The locals bound to the caller's tenant itself. */
export type TenantLocals = ReadonlyMap<string, ClaimRead>;

const bare = (e: ExprIR): ExprIR => (e.kind === "paren" ? bare(e.inner) : e);
const isNull = (e: ExprIR): boolean => e.kind === "literal" && e.lit === "null";

/** The caller's tenant, when `e` is a read of it. */
export function callerTenantRead(
  e: ExprIR,
  tenant: TenantCompares,
  locals: TenantLocals,
): ClaimRead | undefined {
  const x = bare(e);
  if (x.kind === "ref" && x.refKind !== "param") return locals.get(x.name);
  return x.kind === "member" &&
    x.receiver.kind === "ref" &&
    x.receiver.refKind === "current-user" &&
    tenant.claims.has(x.member)
    ? x
    : undefined;
}

/** What must be present for the tenant compare `e` to hold, or undefined where `e`
 *  compares no tenant or a conjunct beside it already asks.  `home` is the context `e`
 *  is written in. */
export function tenantToAskFor(
  e: ExprIR,
  tenant: TenantCompares,
  home: string,
  locals: TenantLocals,
  held: ReadonlySet<string>,
): ExprIR | undefined {
  if (e.kind === "method-call" && e.member === "contains" && e.args.length === 1) {
    const read = callerTenantRead(e.args[0]!, tenant, locals);
    return read && !held.has(heldKey(read)!) ? read : undefined;
  }
  if (e.kind !== "binary" || (e.op !== "==" && e.op !== "!=")) return undefined;
  const sides = [bare(e.left), bare(e.right)] as const;
  if (sides.some(isNull)) return undefined;
  const read =
    callerTenantRead(sides[0], tenant, locals) ?? callerTenantRead(sides[1], tenant, locals);
  if (read && e.op === "==" && sides.some((x) => isOwnedTenant(x, tenant, home))) return undefined;
  const asked = read ?? absentReference(e, sides, tenant.registry);
  const key = asked && heldKey(asked);
  return key !== undefined && !held.has(key) ? asked : undefined;
}

/** The tenant of a row that always has one. */
function isOwnedTenant(x: ExprIR, { owned }: TenantCompares, home: string): boolean {
  return (
    x.kind === "member" &&
    x.receiverType.kind === "entity" &&
    owned.get(aggregateKey(x.receiverType.context ?? home, x.receiverType.name)) === x.member
  );
}

/** The side that can be absent, where a registry reference that can be is compared
 *  with one that cannot. */
function absentReference(
  e: Extract<ExprIR, { kind: "binary" }>,
  sides: readonly [ExprIR, ExprIR],
  registry: string,
): ExprIR | undefined {
  const names = (t: TypeIR | undefined): boolean => t?.kind === "id" && t.targetName === registry;
  const mayBeAbsent = (t: TypeIR | undefined): boolean => t?.kind === "optional" && names(t.inner);
  if (mayBeAbsent(e.leftType) && names(e.rightType)) return sides[0];
  if (mayBeAbsent(e.rightType) && names(e.leftType)) return sides[1];
  return undefined;
}

/** A name for a value read twice without a second effect: a name or a path of members. */
export function heldKey(e: ExprIR): string | undefined {
  const x = bare(e);
  if (x.kind === "this") return "this";
  if (x.kind === "ref") return x.refKind === "this-prop" ? `this.${x.name}` : x.name;
  if (x.kind !== "member") return undefined;
  const of = heldKey(x.receiver);
  return of === undefined ? undefined : `${of}.${x.member}`;
}

/** The values the conjuncts of `e` show to be present where `e` is `want`. */
export function heldWhere(e: ExprIR, want: boolean): string[] {
  const x = bare(e);
  if (x.kind === "unary" && x.op === "!") return heldWhere(x.operand, !want);
  if (x.kind !== "binary") return [];
  if (x.op === (want ? "&&" : "||"))
    return [...heldWhere(x.left, want), ...heldWhere(x.right, want)];
  if (x.op !== (want ? "!=" : "==")) return [];
  const [l, r] = [bare(x.left), bare(x.right)];
  const key = isNull(r) ? heldKey(l) : isNull(l) ? heldKey(r) : undefined;
  return key === undefined ? [] : [key];
}

/** The caller's tenant, where every row `filter` admits has it in `field`: one of its
 *  conjuncts is `this.<field> == <the caller's tenant>`. */
export function tenantFilterOf(filter: ExprIR, field: string): ClaimRead | undefined {
  const e = bare(filter);
  if (e.kind !== "binary") return undefined;
  if (e.op === "&&") return tenantFilterOf(e.left, field) ?? tenantFilterOf(e.right, field);
  if (e.op !== "==") return undefined;
  const sides = [bare(e.left), bare(e.right)];
  const own = sides.find(
    (x) => x.kind === "member" && x.receiver.kind === "this" && x.member === field,
  );
  const caller = sides.find((x) => x !== own);
  return own &&
    caller?.kind === "member" &&
    caller.receiver.kind === "ref" &&
    caller.receiver.refKind === "current-user"
    ? caller
    : undefined;
}
