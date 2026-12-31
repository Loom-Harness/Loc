// Which answers hold the address of a stored file that has to name a tenant.
//
// A browser follows such an address with the sign-in alone, so where a request
// can work in another tenant than the sign-in implies, the address names the one
// the caller works in (`link-tenant.ts`).  Whoever writes that answer then needs
// the caller, as it does to redact a masked field.  Everywhere else an address
// follows from the file's key.
//
// A file on a row of a tenant is in that tenant, whoever reads the row: a read with
// `ignoring tenantOwned`, or in a `with currentTenant` block, answers rows of others
// than the caller's.  Rows that are shared into other tenants are the exception
// (`addressTenantField`): their reader opens the file from where the row is shared to.

import { polymorphicReadFor } from "../enrich/read-scope.js";
import type { AggregateIR, BoundedContextIR, EntityPartIR, TypeIR } from "../types/loom-ir.js";
import { findValueObjectInScope } from "../util/reachable-types.js";
import { responseWireFor } from "../util/response-wire.js";
import { aggregateWireMasked } from "./mask-points.js";
import { rowTenantField } from "./tenant-tables.js";

/** Whether an answer holding a value of type `t` names the caller's tenant. */
export function linksFile(
  t: TypeIR,
  ctx: BoundedContextIR,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (!ctx.linksNameTenant) return false;
  const inside = (types: readonly { readonly type: TypeIR }[], name: string): boolean =>
    !seen.has(name) && types.some((f) => linksFile(f.type, ctx, new Set([...seen, name])));
  switch (t.kind) {
    case "primitive":
      return t.name === "File";
    case "optional":
      return linksFile(t.inner, ctx, seen);
    case "array":
      return linksFile(t.element, ctx, seen);
    case "genericInstance":
      return linksFile(t.arg, ctx, seen);
    case "union":
      return t.variants.some((v) => linksFile(v, ctx, seen));
    case "valueobject":
      return inside(findValueObjectInScope(ctx, t.name)?.fields ?? [], t.name);
    case "entity": {
      const row = [...ctx.aggregates, ...ctx.aggregates.flatMap((a) => a.parts)].find(
        (a) => a.name === t.name,
      );
      if (row && (t.declKind === "aggregate" || t.declKind === "part"))
        return inside(responseWireFor(ctx.payloads, row), t.name);
      const record = ctx.payloads.find((p) => p.name === t.name);
      if (record?.variants) return record.variants.some((v) => linksFile(v, ctx, seen));
      return inside(record?.fields ?? [], t.name);
    }
    case "id":
    case "enum":
    case "none":
    case "slot":
    case "action":
      return false;
    default: {
      const unreachable: never = t;
      return unreachable;
    }
  }
}

/** Whether one of `fields` does. */
export const fieldsLinkFile = (
  fields: readonly { readonly type: TypeIR }[],
  ctx: BoundedContextIR,
): boolean => fields.some((f) => linksFile(f.type, ctx));

/** Whether a row of `ent`, an aggregate or a contained part, does. */
export const rowLinksFile = (ent: AggregateIR | EntityPartIR, ctx: BoundedContextIR): boolean =>
  fieldsLinkFile(responseWireFor(ctx.payloads, ent), ctx);

/** The field of `agg` naming the tenant the address of a row's file names, or undefined
 *  where it names the one its reader works in: a row of no tenant, and a row that a
 *  policy lets other tenants read, who are no members of the row's own. */
export function addressTenantField(agg: AggregateIR, ctx: BoundedContextIR): string | undefined {
  if (!ctx.linksNameTenant) return undefined;
  const shared =
    ctx.policyRowRules.some((r) => r.aggregate === agg.name) ||
    [...ctx.policyReadLevels, ...ctx.policyWriteLevels].some(
      (l) => l.aggregate === agg.name && l.level === "crossTenant",
    );
  return shared ? undefined : rowTenantField(agg)?.name;
}

/** Whether the answer of a row of `agg` depends on its caller: it redacts a field, or
 *  links a file. */
export const wireAsksCaller = (agg: AggregateIR, ctx: BoundedContextIR): boolean =>
  aggregateWireMasked(agg) || rowLinksFile(agg, ctx);

/** The concretes the read of the abstract `base` answers by a serializer that does. */
export const callerAskingVariants = (
  base: AggregateIR,
  ctx: BoundedContextIR,
): ReadonlySet<string> => {
  const asking = new Set(ctx.aggregates.filter((a) => wireAsksCaller(a, ctx)).map((a) => a.name));
  return new Set(
    (polymorphicReadFor(base, ctx.aggregates)?.variants ?? [])
      .map((v) => v.aggregate)
      .filter((name) => asking.has(name)),
  );
};
