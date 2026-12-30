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
import { claimAwareView } from "../ir/plan/absent-claims.js";
import { withoutBaseReadHandlers, withoutBaseReadRoutes } from "../ir/plan/base-reads.js";
import { withChangeAuditAsAudited } from "../ir/plan/frozen-change-audit.js";
import { withoutScaffoldedHandlers, withScaffoldedApiDerived } from "../ir/plan/frozen-scaffold.js";
import { withLongWidenings } from "../ir/plan/long-widening.js";
import {
  scaffoldedQueryRoutes,
  withoutScaffoldedQueryReads,
} from "../ir/plan/query-projection-reads.js";
import { withSharedNames } from "../ir/plan/shared-names.js";
import type {
  ApiIR,
  BoundedContextIR,
  DeployableIR,
  EnrichedDeclaredSystemIR,
  EnrichedSystemIR,
} from "../ir/types/loom-ir.js";
import { deployableView, refuseTenancyRead } from "../ir/util/tenancy-view.js";
import { mountedUis } from "../ir/validate/checks/ui-framework-checks.js";
import { frozenUiTarget } from "../platform/frozen-ui.js";
import { factsFor } from "../platform/metadata.js";
import { frozenTenantContext, frozenTenantView } from "./frozen-tenant-view.js";

const isFrozen = (d: Pick<DeployableIR, "platform">): boolean =>
  factsFor(d.platform)?.frozen === true;

/** The system as `d`'s tenancy sees it, with the tenant as `d` stores it. */
export function tenancyViewFor(sys: EnrichedDeclaredSystemIR, d: DeployableIR): EnrichedSystemIR {
  const view = deployableView(sys, d);
  return isFrozen(d) ? frozenTenantView(view) : view;
}

const rendersFrozen = (sys: EnrichedSystemIR, d: DeployableIR): boolean =>
  isFrozen(d) || mountedUis(sys, d).some(({ fw }) => frozenUiTarget(fw, d) !== undefined);

/** `sys` as `tenancyViewFor` gives it, each declaration by the name `d`'s code and
 *  wire contract give it (`src/ir/plan/shared-names.ts`).  A frozen target holds
 *  no two of a name: `loom.target-frozen-unsupported` refuses the model. */
export function namedView(sys: EnrichedDeclaredSystemIR, d: DeployableIR): EnrichedSystemIR {
  const view = tenancyViewFor(sys, d);
  return rendersFrozen(view, d) ? view : withSharedNames(view, d);
}

/** The system as `d` renders it: a live target reads
 *  the authorization predicates with the absent-claim rule written into them, and
 *  the implicit conversions between `int`, `long` and `decimal` written out. */
export function viewForEmission(sys: EnrichedDeclaredSystemIR, d: DeployableIR): EnrichedSystemIR {
  const view = namedView(sys, d);
  return rendersFrozen(view, d) ? view : withLongWidenings(claimAwareView(view));
}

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
 *  the tables those backends write.  Each tenancy's view is lowered with it, so
 *  a project and the schema it runs on read the same contexts. */
export function systemForSchema(sys: EnrichedDeclaredSystemIR): EnrichedDeclaredSystemIR {
  const lowered = <S extends EnrichedDeclaredSystemIR>(s: S): S => ({
    ...s,
    subdomains: s.subdomains.map((sub) => ({
      ...sub,
      contexts: sub.contexts.map((c) =>
        onlyFrozenHosted(sys, c.name) ? frozenTenantContext(withChangeAuditAsAudited(c), sys) : c,
      ),
    })),
  });
  return refuseTenancyRead({
    ...lowered(sys),
    ...(sys.tenancyViews ? { tenancyViews: sys.tenancyViews.map(lowered) } : {}),
  });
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
