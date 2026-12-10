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
//     (`src/ir/plan/query-projection-reads.ts`).
//
// A construct the author wrote is never dropped here: phase ⑦ refuses it on a
// frozen backend (`loom.target-frozen-unsupported`).

import { contextForDeployable } from "../ir/enrich/builtin-hosting.js";
import {
  scaffoldedQueryRoutes,
  withoutScaffoldedQueryReads,
} from "../ir/plan/query-projection-reads.js";
import type { ApiIR, BoundedContextIR, DeployableIR } from "../ir/types/loom-ir.js";
import { factsFor } from "../platform/metadata.js";

const isFrozen = (d: Pick<DeployableIR, "platform">): boolean =>
  factsFor(d.platform)?.frozen === true;

/** `ctx` as deployable `d` emits it. */
export function contextForEmission<C extends BoundedContextIR>(
  ctx: C,
  d: Pick<DeployableIR, "platform">,
): C {
  const view = contextForDeployable(ctx, d);
  return isFrozen(d) ? withoutScaffoldedQueryReads(view) : view;
}

/** `sys` as deployable `d` emits it: on a frozen backend, its apis without the
 *  routes macros wrote to the reads `contextForEmission` drops. */
export function systemForEmission<
  S extends {
    readonly apis: readonly ApiIR[];
    readonly subdomains: readonly { readonly contexts: readonly BoundedContextIR[] }[];
  },
>(sys: S, d: Pick<DeployableIR, "platform">): S {
  if (!isFrozen(d)) return sys;
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  let changed = false;
  const apis = sys.apis.map((api) => {
    const skipped = scaffoldedQueryRoutes(api, contexts);
    if (skipped.size === 0) return api;
    changed = true;
    return { ...api, routes: api.routes.filter((r) => !skipped.has(r)) };
  });
  return changed ? { ...sys, apis } : sys;
}
