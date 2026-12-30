// Tenant compares (docs/tenancy.md → "Comparing tenants").
//
// "No tenant" is a value a caller and a row can both have, and it is no tenant they
// share: two references to the registry are equal only where there is one.  The rule
// reads the types of the two sides, never where a value came from, so a parameter, a
// local, a branch and a domain service need no rule of their own.  It is written into the
// model, so the SQL of both adapters and the in-memory reads of a document or a stream
// render the same expression and none decides it:
//
//   row.org == currentTenant    currentTenant != null && row.org == currentTenant
//   row.org != currentTenant    !(row.org == currentTenant)
//   orgs.contains(mine)         mine != null && orgs.contains(mine)
//
// A filter, a gate and a mask admit only on true, so there `!=` asks for both sides.
// `currentTenant` is typed as present and may be absent, so a type that is not optional
// shows nothing: only a stored tenant and a literal are known to be there.  A compare
// that cannot be written this way is refused (`loom.tenant-compare-unfollowed`).
// `test/system/tenant-compare-census.test.ts` holds every compare to this.

import { PRINCIPAL_OPERATING_TENANT } from "../../util/principal.js";
import type { BoundDeclIR, ExprIR, SystemIR, TypeIR } from "../types/loom-ir.js";
import type { ClaimRead } from "../util/row-scope.js";
import { isIdOf, isRegistry, registryDecl } from "../util/tenancy-registry.js";
import { tenantField } from "../util/tenant-field.js";
import { walkExprDeep } from "../util/walk.js";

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
  readonly registry: BoundDeclIR;
  /** The tenant field of each aggregate (`<Context>.<Aggregate>`) whose every row has a
   *  tenant: the column is NOT NULL, so a compare with it asks for nothing.  The rows of a runtime table and of a
   *  stream can have none, and the registry's own id is the tenant's. */
  readonly owned: ReadonlyMap<string, string>;
  /** The value objects (`<Context>.<ValueObject>`) that hold a reference to the registry. */
  readonly carriers: ReadonlySet<string>;
}

const declarationKey = (context: string, name: string): string => `${context}.${name}`;

export function tenantComparesOf(
  sys: Pick<SystemIR, "tenancy" | "subdomains">,
): TenantCompares | undefined {
  if (!sys.tenancy) return undefined;
  // Without a registry (a refused model) the claims are still compared.
  const registry = registryDecl(sys.tenancy) ?? { context: "", name: sys.tenancy.registryName };
  const owned = new Map<string, string>();
  for (const ctx of sys.subdomains.flatMap((s) => s.contexts))
    for (const agg of ctx.aggregates) {
      const key = declarationKey(ctx.name, agg.name);
      const field = tenantField(agg);
      if (isRegistry(sys.tenancy, ctx.name, agg.name)) owned.set(key, "id");
      else if (field?.type.kind === "id" && !field.optional && agg.persistedAs !== "eventLog")
        owned.set(key, field.name);
    }
  return {
    claims: new Set(callerTenantClaims(sys)),
    registry,
    owned,
    carriers: carriersOf(sys, registry),
  };
}

function carriersOf(sys: Pick<SystemIR, "subdomains">, registry: BoundDeclIR): ReadonlySet<string> {
  const objects = sys.subdomains.flatMap((s) =>
    s.contexts.flatMap((c) => c.valueObjects.map((object) => ({ home: c.name, object }))),
  );
  const carriers = new Set<string>();
  // Value objects nest without a cycle, so as many rounds as there are reach all.
  for (let before = -1; before !== carriers.size; ) {
    before = carriers.size;
    for (const { home, object } of objects)
      if (
        object.fields.some((f) => names(f.type, registry, home) || carries(f.type, carriers, home))
      )
        carriers.add(declarationKey(home, object.name));
  }
  return carriers;
}

/** Whether `t` is a reference to the registry, a list of them included. */
const names = (t: TypeIR | undefined, registry: BoundDeclIR, home: string): boolean =>
  t?.kind === "optional"
    ? names(t.inner, registry, home)
    : t?.kind === "array"
      ? names(t.element, registry, home)
      : isIdOf(t, registry, home);

const carries = (t: TypeIR | undefined, carriers: ReadonlySet<string>, home: string): boolean =>
  t?.kind === "optional"
    ? carries(t.inner, carriers, home)
    : t?.kind === "array"
      ? carries(t.element, carriers, home)
      : t?.kind === "valueobject" && carriers.has(declarationKey(t.context ?? home, t.name));

/** Whether `e` compares whole value objects that hold a reference to the registry: they
 *  are equal field by field, so two without a tenant would be. */
export function comparesCarriers(e: ExprIR, { carriers }: TenantCompares, home: string): boolean {
  if (e.kind === "method-call" && e.member === "contains")
    return carries(e.receiverType, carriers, home);
  if (e.kind !== "binary" || (e.op !== "==" && e.op !== "!=")) return false;
  if (isNull(bare(e.left)) || isNull(bare(e.right))) return false;
  return carries(e.leftType, carriers, home) || carries(e.rightType, carriers, home);
}

const bare = (e: ExprIR): ExprIR => (e.kind === "paren" ? bare(e.inner) : e);
const isNull = (e: ExprIR): boolean => e.kind === "literal" && e.lit === "null";

/** A read of the caller's tenant itself. */
const isCallerTenant = (x: ExprIR, { claims }: TenantCompares): boolean =>
  x.kind === "member" &&
  x.receiver.kind === "ref" &&
  x.receiver.refKind === "current-user" &&
  claims.has(x.member);

/** A compare of two references to the registry. */
export interface TenantCompare {
  /** `!=`; `==` and `contains` are not. */
  readonly differs: boolean;
  /** Each side that can be absent, the one to ask first at the front. */
  readonly absentable: readonly ExprIR[];
  /** One side is always there, so `==` holds for no two that are absent. */
  readonly anchored: boolean;
}

/** The tenant compare `e` is, `e` being written in the context `home`. */
export function tenantCompareOf(
  e: ExprIR,
  tenant: TenantCompares,
  home: string,
): TenantCompare | undefined {
  const { registry } = tenant;
  if (e.kind === "method-call" && e.member === "contains" && e.args.length === 1) {
    const sought = bare(e.args[0]!);
    if (!names(e.receiverType, registry, home) && !isCallerTenant(sought, tenant)) return undefined;
    const there = isAlwaysThere(sought, tenant, home);
    return { differs: false, absentable: there ? [] : [sought], anchored: there };
  }
  if (e.kind !== "binary" || (e.op !== "==" && e.op !== "!=")) return undefined;
  const sides = [bare(e.left), bare(e.right)];
  if (sides.some(isNull)) return undefined;
  if (
    !names(e.leftType, registry, home) &&
    !names(e.rightType, registry, home) &&
    !sides.some((x) => isCallerTenant(x, tenant))
  )
    return undefined;
  const absentable = sides.filter((x) => !isAlwaysThere(x, tenant, home));
  // The caller's tenant is asked first, and then the row's own value, which SQL reads
  // from a column where an argument would be a bound value.
  const rank = (x: ExprIR): number =>
    isCallerTenant(x, tenant) ? 0 : heldKey(x)?.startsWith("this") ? 1 : isRepeatable(x) ? 2 : 3;
  return {
    differs: e.op === "!=",
    absentable: [...absentable].sort((a, b) => rank(a) - rank(b)),
    anchored: absentable.length < sides.length,
  };
}

/** A literal, or the tenant of a row that always has one. */
function isAlwaysThere(x: ExprIR, { owned }: TenantCompares, home: string): boolean {
  if (x.kind === "literal") return true;
  return (
    x.kind === "member" &&
    x.receiverType.kind === "entity" &&
    owned.get(declarationKey(x.receiverType.context ?? home, x.receiverType.name)) === x.member
  );
}

/** The kinds that read a value and call nothing. */
const READS: ReadonlySet<ExprIR["kind"]> = new Set([
  "literal",
  "this",
  "id",
  "ref",
  "paren",
  "member",
  "unary",
  "binary",
  "coalesce",
  "ternary",
]);

/** Whether `e` can stand twice: it calls nothing. */
export function isRepeatable(e: ExprIR): boolean {
  let reads = true;
  walkExprDeep(e, (n) => {
    reads &&= READS.has(n.kind);
  });
  return reads;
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
