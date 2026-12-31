// An event's tenant, and which data is tenant-less (docs/tenancy.md → "Tenant-less
// bodies"; docs/target-language.md §8 Tenancy).
//
// Under a tenancy, an event is a TENANT event: it carries a tenant, the
// tenant of the row it is raised on, else the raiser's.  A shared
// event (one no tenancy word reaches) carries none.  Without tenancy no event carries a tenant.  This
// one fact (`eventOrg`, beside the aggregate stances in
// `src/ir/util/tenant-stance.ts`, where the enrich-time fold verdict can read
// it) decides it for every reader: the fold's tenant column, the realtime room
// an event is routed to, and the shared-context list below.  A reader that decides an event's tenant from the
// aggregates that raise it, or from the ids it carries, disagrees with the
// envelope, which always carries the raiser's origin;
// `test/system/event-tenant-census.test.ts` keeps the decision here.
//
// Tenant-less DATA is the other half: a shared aggregate and a shared event are shared by every tenant, so a reference from them into
// tenant data (`X id` of a `tenantOwned` aggregate) would show one tenant's row
// id to every tenant.  The registry is not tenant data in that sense: each tenant is
// a registry row, and shared data may name one.

import type {
  AggregateIR,
  BoundedContextIR,
  EventIR,
  SystemIR,
  TypeIR,
  ValueObjectIR,
} from "../types/loom-ir.js";
import { homeOf } from "../util/home-of.js";
import { concretesOf } from "../util/inheritance.js";
import { classifyTenantStance, eventOrg, isTenantData } from "../util/tenant-stance.js";
import { aggregateAt } from "./declaration-home.js";

/** True when `agg` holds tenant-less (shared) data under `sys`: no
 *  tenancy word reaches it.  The registry, a `tenantOwned` aggregate and an aggregate
 *  of a system without tenancy are not. */
export function aggregateIsOrgless(
  sys: Pick<SystemIR, "tenancy">,
  agg: Pick<AggregateIR, "name" | "capabilities">,
  context: string,
): boolean {
  return classifyTenantStance(agg, context, sys) === "crossTenant";
}

/** Which of `events`, the declarations one deployable's code holds, carry no
 *  tenant, by name: a name is one event there (`src/ir/util/event-key.ts`), and a
 *  namesake elsewhere in the system says nothing about it.  A reaction to one runs
 *  as the system principal with no tenant, whichever tenant raised it
 *  (docs/tenancy.md → "Tenant-less bodies"), so every target's dispatcher and
 *  outbox capture read this set.  Empty without tenancy. */
export function orglessEventNames(
  sys: Pick<SystemIR, "tenancy">,
  events: readonly EventIR[],
): ReadonlySet<string> {
  if (!sys.tenancy) return new Set();
  return new Set(events.filter((e) => eventOrg(sys, e) === "none").map((e) => e.name));
}

/** The contexts that hold only tenant-less data under `sys`, by name: every
 *  aggregate is shared or the registry, and every event is tenant-less.
 *  Empty without tenancy (there is no tenant to share across). */
export function sharedContexts(sys: Pick<SystemIR, "tenancy" | "subdomains">): string[] {
  if (!sys.tenancy) return [];
  const out: string[] = [];
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      if (ctx.aggregates.length === 0 && ctx.events.length === 0) continue;
      const aggsShared = ctx.aggregates.every((a) => {
        const stance = classifyTenantStance(a, ctx.name, sys);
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
  /** The aggregate the field names by id. */
  target: string;
  /** Set when `target` is a shared abstract base: its `tenantOwned` subtypes,
   *  whose rows the id can name. */
  subtypes?: readonly string[];
}

/** Every reference from tenant-less data of `ctx` into tenant data: an `X id`
 *  field (in a list, an optional, a union or a value object) of a `crossTenant`
 *  aggregate or event, where `X` is a `tenantOwned` aggregate of `sys`, or an
 *  abstract base of one. */
export function orglessTenantRefs(
  sys: Pick<SystemIR, "tenancy" | "subdomains">,
  ctx: BoundedContextIR,
): OrglessTenantRef[] {
  if (!sys.tenancy) return [];
  const all = sys.subdomains.flatMap((sd) => sd.contexts);
  const out: OrglessTenantRef[] = [];
  const visit = (
    owner: string,
    ownerKind: OrglessTenantRef["ownerKind"],
    path: string,
    t: TypeIR,
    seen: ReadonlySet<ValueObjectIR>,
    // The context `t` is written in: a value object of another one names its
    // own neighbours.
    at: BoundedContextIR = ctx,
  ): void => {
    switch (t.kind) {
      case "id": {
        const found = aggregateAt({ ...t, name: t.targetName }, at, all);
        if (!found) return;
        if (isTenantData(found.agg))
          out.push({ owner, ownerKind, field: path, target: t.targetName });
        else {
          const rows = concretesOf(found.agg, found.home.aggregates).filter(isTenantData);
          if (rows.length > 0)
            out.push({
              owner,
              ownerKind,
              field: path,
              target: t.targetName,
              subtypes: rows.map((a) => a.name),
            });
        }
        return;
      }
      case "optional":
        visit(owner, ownerKind, path, t.inner, seen, at);
        return;
      case "array":
        visit(owner, ownerKind, path, t.element, seen, at);
        return;
      case "genericInstance":
        visit(owner, ownerKind, path, t.arg, seen, at);
        return;
      case "union":
        for (const v of t.variants) visit(owner, ownerKind, path, v, seen, at);
        return;
      case "valueobject": {
        const home = homeOf(t, at, all);
        const vo = home?.valueObjects.find((v) => v.name === t.name);
        if (!home || !vo || seen.has(vo)) return;
        const next = new Set(seen).add(vo);
        for (const f of vo.fields) visit(owner, ownerKind, `${path}.${f.name}`, f.type, next, home);
        return;
      }
      default:
        return;
    }
  };
  for (const agg of ctx.aggregates) {
    if (agg.isAbstract || !aggregateIsOrgless(sys, agg, ctx.name)) continue;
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
