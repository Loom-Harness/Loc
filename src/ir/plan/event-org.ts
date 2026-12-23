// An event's tenant, and which data is tenant-less (docs/tenancy.md → "Tenant-less
// bodies"; docs/target-language.md §8 Tenancy).
//
// Under a tenancy, an event is a TENANT event: it carries a tenant, the
// tenant of the row it is raised on, else the raiser's.  An event declared
// `crossTenant` carries none.  Without tenancy no event carries a tenant.  This
// one fact (`eventOrg`, beside the aggregate stances in
// `src/ir/util/tenant-stance.ts`, where the enrich-time fold verdict can read
// it) decides it for every reader: the fold's tenant column, the realtime room
// an event is routed to, and the shared-context list below.  A reader that decides an event's tenant from the
// aggregates that raise it, or from the ids it carries, disagrees with the
// envelope, which always carries the raiser's origin;
// `test/system/event-tenant-census.test.ts` keeps the decision here.
//
// Tenant-less DATA is the other half: a `crossTenant` aggregate and a
// `crossTenant` event are shared by every tenant, so a reference from them into
// tenant data (`X id` of a `tenantOwned` aggregate) would show one tenant's row
// id to every tenant.  The registry is not tenant data in that sense: each tenant is
// a registry row, and shared data may name one.

import type {
  AggregateIR,
  BoundedContextIR,
  SystemIR,
  TypeIR,
  ValueObjectIR,
} from "../types/loom-ir.js";
import { classifyTenantStance, eventOrg } from "../util/tenant-stance.js";

/** True when `agg` holds tenant-less (shared) data under `sys`: it is declared
 *  `crossTenant`.  The registry, a `tenantOwned` aggregate and an aggregate
 *  of a system without tenancy are not. */
export function aggregateIsOrgless(
  sys: Pick<SystemIR, "tenancy">,
  agg: Pick<AggregateIR, "name" | "capabilities">,
): boolean {
  return classifyTenantStance(agg, sys) === "crossTenant";
}

/** The events of `sys` that carry no tenant, by name.  A reaction to one runs as
 *  the system principal with no tenant, whichever tenant raised it (docs/tenancy.md
 *  → "Tenant-less bodies"), so every target's dispatcher and outbox capture
 *  read this set.  Empty without tenancy. */
export function orglessEventNames(sys: SystemIR): ReadonlySet<string> {
  if (!sys.tenancy) return new Set();
  return new Set(
    sys.subdomains.flatMap((sd) =>
      sd.contexts.flatMap((c) =>
        c.events.filter((e) => eventOrg(sys, e) === "none").map((e) => e.name),
      ),
    ),
  );
}

/** The contexts that hold only tenant-less data under `sys`, by name: every
 *  aggregate is `crossTenant` or the registry, and every event is tenant-less.
 *  Empty without tenancy (there is no tenant to share across). */
export function sharedContexts(sys: Pick<SystemIR, "tenancy" | "subdomains">): string[] {
  if (!sys.tenancy) return [];
  const out: string[] = [];
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      if (ctx.aggregates.length === 0 && ctx.events.length === 0) continue;
      const aggsShared = ctx.aggregates.every((a) => {
        const stance = classifyTenantStance(a, sys);
        return stance === "crossTenant" || stance === "registry";
      });
      const eventsShared = ctx.events.every((e) => eventOrg(sys, e) === "none");
      if (aggsShared && eventsShared) out.push(ctx.name);
    }
  }
  return out;
}

/** One field of a tenant-less declaration that references tenant data. */
export interface OrglessTenantRef {
  /** The tenant-less aggregate or event. */
  owner: string;
  ownerKind: "aggregate" | "event";
  /** The field path, through value objects (`address.site`). */
  field: string;
  /** The `tenantOwned` aggregate the field names by id. */
  target: string;
}

/** Every reference from tenant-less data of `ctx` into tenant data: an `X id`
 *  field (in a list, an optional, a union or a value object) of a `crossTenant`
 *  aggregate or event, where `X` is a `tenantOwned` aggregate of `sys`. */
export function orglessTenantRefs(
  sys: Pick<SystemIR, "tenancy" | "subdomains">,
  ctx: BoundedContextIR,
): OrglessTenantRef[] {
  if (!sys.tenancy) return [];
  const all = sys.subdomains.flatMap((sd) => sd.contexts);
  const tenantOwned = new Set(
    all
      .flatMap((c) => c.aggregates)
      .filter((a) => classifyTenantStance(a, sys) === "tenantOwned")
      .map((a) => a.name),
  );
  if (tenantOwned.size === 0) return [];
  const valueObjects = new Map<string, ValueObjectIR>();
  for (const c of all)
    for (const vo of c.valueObjects) if (!valueObjects.has(vo.name)) valueObjects.set(vo.name, vo);

  const out: OrglessTenantRef[] = [];
  const visit = (
    owner: string,
    ownerKind: OrglessTenantRef["ownerKind"],
    path: string,
    t: TypeIR,
    seen: ReadonlySet<string>,
  ): void => {
    switch (t.kind) {
      case "id":
        if (tenantOwned.has(t.targetName))
          out.push({ owner, ownerKind, field: path, target: t.targetName });
        return;
      case "optional":
        visit(owner, ownerKind, path, t.inner, seen);
        return;
      case "array":
        visit(owner, ownerKind, path, t.element, seen);
        return;
      case "genericInstance":
        visit(owner, ownerKind, path, t.arg, seen);
        return;
      case "union":
        for (const v of t.variants) visit(owner, ownerKind, path, v, seen);
        return;
      case "valueobject": {
        const vo = valueObjects.get(t.name);
        if (!vo || seen.has(vo.name)) return;
        const next = new Set(seen).add(vo.name);
        for (const f of vo.fields) visit(owner, ownerKind, `${path}.${f.name}`, f.type, next);
        return;
      }
      default:
        return;
    }
  };
  for (const agg of ctx.aggregates) {
    if (agg.isAbstract || !aggregateIsOrgless(sys, agg)) continue;
    for (const f of agg.fields) visit(agg.name, "aggregate", f.name, f.type, new Set());
    for (const part of agg.parts)
      for (const f of part.fields)
        visit(agg.name, "aggregate", `${part.name}.${f.name}`, f.type, new Set());
  }
  for (const ev of ctx.events) {
    if (eventOrg(sys, ev) === "org") continue;
    for (const f of ev.fields) visit(ev.name, "event", f.name, f.type, new Set());
  }
  return out;
}
