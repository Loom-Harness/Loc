// The model as one deployable emits it.
//
// A frozen backend takes no new rendering, so the declarations and routes a
// macro writes for a construct it does not render are absent from what it
// emits, and it keeps answering the slot through the derived surface:
//
//   - a built-in aggregate stays out of a context a frozen backend hosts
//     (`contextForDeployable`, `src/ir/enrich/builtin-hosting.ts`);
//   - a queryHandler a macro wrote over a query-time projection, its request
//     record, and the route a macro wrote to it
//     (`src/ir/plan/query-projection-reads.ts`);
//   - the routes `routes(of: S)` wrote, and the handlers `handlers`
//     wrote: a frozen backend serves subdomain `S` through its derived surface
//     (`src/ir/plan/frozen-scaffold.ts`).
//
// A construct the author wrote is never dropped here: phase ⑦ refuses it on a
// frozen backend (`loom.target-frozen-unsupported`).

import { contextForDeployable, onlyFrozenHosted } from "../ir/enrich/builtin-hosting.js";
import { withoutBaseReadHandlers, withoutBaseReadRoutes } from "../ir/plan/base-reads.js";
import { withChangeAuditAsAudited } from "../ir/plan/frozen-change-audit.js";
import { withoutScaffoldedHandlers, withScaffoldedApiDerived } from "../ir/plan/frozen-scaffold.js";
import {
  scaffoldedQueryRoutes,
  withoutScaffoldedQueryReads,
} from "../ir/plan/query-projection-reads.js";
import type { ApiIR, BoundedContextIR, DeployableIR } from "../ir/types/loom-ir.js";
import { factsFor } from "../platform/metadata.js";

const isFrozen = (d: Pick<DeployableIR, "platform">): boolean =>
  factsFor(d.platform)?.frozen === true;

/** `ctx` as deployable `d` emits it, `apis` being the system's apis. */
export function contextForEmission<C extends BoundedContextIR>(
  ctx: C,
  d: Pick<DeployableIR, "platform">,
  apis: readonly ApiIR[],
): C {
  const view = contextForDeployable(ctx, d);
  const emitted = isFrozen(d)
    ? withChangeAuditAsAudited(withoutScaffoldedHandlers(withoutScaffoldedQueryReads(view), apis))
    : view;
  return withoutBaseReadHandlers(emitted);
}

/** `sys` as its schema is derived: a context only frozen backends host keeps
 *  the tables those backends write.  Its `tenancyViews` need no such step: a
 *  system with several tenancies has no frozen backend (`tenancy:several@system`). */
export function systemForSchema<
  S extends {
    readonly deployables: readonly { platform: string; contextNames: readonly string[] }[];
    readonly subdomains: readonly { readonly contexts: readonly BoundedContextIR[] }[];
  },
>(sys: S): S {
  return {
    ...sys,
    subdomains: sys.subdomains.map((s) => ({
      ...s,
      contexts: s.contexts.map((c) =>
        onlyFrozenHosted(sys, c.name) ? withChangeAuditAsAudited(c) : c,
      ),
    })),
  };
}

/** `sys` as deployable `d` emits it: its apis without the routes the base
 *  reader serves, and on a frozen backend without the routes macros wrote to
 *  the reads `contextForEmission` drops. */
export function systemForEmission<
  S extends {
    readonly apis: readonly ApiIR[];
    readonly subdomains: readonly {
      readonly name: string;
      readonly contexts: readonly BoundedContextIR[];
    }[];
  },
>(sys: S, d: Pick<DeployableIR, "platform">): S {
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  let changed = false;
  const subdomains = sys.subdomains.map((s) => {
    if (!isFrozen(d)) return s;
    const lowered = s.contexts.map((c) => {
      const view = withChangeAuditAsAudited(c);
      changed ||= view !== c;
      return view;
    });
    return { ...s, contexts: lowered };
  });
  const apis = sys.apis.map((declared) => {
    const api = withoutBaseReadRoutes(declared, contexts);
    if (api !== declared) changed = true;
    if (!isFrozen(d)) return api;
    const skipped = scaffoldedQueryRoutes(api, contexts);
    const kept =
      skipped.size === 0 ? api : { ...api, routes: api.routes.filter((r) => !skipped.has(r)) };
    const derived = withScaffoldedApiDerived(kept);
    if (derived === api) return api;
    changed = true;
    return derived;
  });
  return changed ? { ...sys, apis, subdomains } : sys;
}
