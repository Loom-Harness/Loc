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
//   - the routes `scaffoldApi(of: S)` wrote, and the handlers `scaffoldHandlers`
//     wrote: a frozen backend serves subdomain `S` through its derived surface
//     (`src/ir/plan/frozen-scaffold.ts`).
//
// A construct the author wrote is never dropped here: phase ⑦ refuses it on a
// frozen backend (`loom.target-frozen-unsupported`).

import { contextForDeployable } from "../ir/enrich/builtin-hosting.js";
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
  return isFrozen(d) ? withoutScaffoldedHandlers(withoutScaffoldedQueryReads(view), apis) : view;
}

/** `sys` as deployable `d` emits it: on a frozen backend, its apis without the
 *  routes macros wrote to the reads `contextForEmission` drops. */
export function systemForEmission<
  S extends {
    readonly apis: readonly ApiIR[];
    readonly subdomains: readonly {
      readonly name: string;
      readonly contexts: readonly BoundedContextIR[];
    }[];
  },
>(sys: S, d: Pick<DeployableIR, "platform">): S {
  if (!isFrozen(d)) return sys;
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  let changed = false;
  const apis = sys.apis.map((api) => {
    const skipped = scaffoldedQueryRoutes(api, contexts);
    const kept =
      skipped.size === 0 ? api : { ...api, routes: api.routes.filter((r) => !skipped.has(r)) };
    const derived = withScaffoldedApiDerived(kept);
    if (derived === api) return api;
    changed = true;
    return derived;
  });
  return changed ? { ...sys, apis } : sys;
}
