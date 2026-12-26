// Whether a deployable mounts the derived REST surface of a context it hosts.
//
// A deployable mounts an api's routes only when it serves that api.  Hosting a
// context gives it the context's domain code and persistence, and nothing on
// the wire: its derived create / read / operation / destroy / history routes
// are mounted for a context only when a served api says `routes(of: S)` of the
// context's subdomain.  An api with hand-written routes alone serves exactly
// those.  A context no served api covers mounts no derived route at all.
//
// The slots an explicit `route` occupies yield the derived route on them, so a
// deployable that serves an api also yields the slots of the routes IT mounts —
// the routes of an api another deployable serves are not its own.  A route
// sending a workflow's implicit `Start<W>` at `POST /workflows/<w>` occupies
// no slot: the workflow's command route answers it (`startedWorkflow`).

import { servedPerContext } from "../../util/builtin-aggregates.js";
import type {
  AggregateIR,
  ApiIR,
  BoundedContextIR,
  DeployableIR,
  TypeIR,
} from "../types/loom-ir.js";
import { explicitRouteSlot, routeSlot } from "../util/api-surface.js";
import { isQueryStringType } from "../util/query-string-type.js";
import { apisServedBy } from "../util/routed-handler.js";
import { answersWrittenRoutesOnly } from "../util/written-routes-only.js";
import { isBaseReadRoute } from "./base-reads.js";
import { routeContext, startedWorkflow } from "./route-handler.js";

interface SubdomainWithContexts {
  readonly name: string;
  readonly contexts: readonly { readonly name: string }[];
}

/** What `d` mounts of the derived surface of the context named `context`. */
export type DerivedSurface =
  /** No served api covers the context's subdomain: no derived route. */
  | { readonly mounted: false }
  /** The derived surface is mounted, yielding `slots` to the explicit routes
   *  of the apis `d` serves into the context. */
  | {
      readonly mounted: true;
      readonly api: string;
      readonly slots: readonly string[];
      /** The slots whose written route the surface itself answers: a workflow's
       *  command route, or an abstract base's reader. */
      readonly standing: readonly string[];
    };

export function derivedSurfaceOf(
  d: Pick<DeployableIR, "serves">,
  sys: { readonly apis: readonly ApiIR[]; readonly subdomains: readonly SubdomainWithContexts[] },
  context: string,
  /** The contexts a sent record resolves in; a route standing for a
   *  workflow's command route claims no slot. */
  contexts: readonly SurfaceContext[] = [],
): DerivedSurface {
  const subdomain = sys.subdomains.find((s) => s.contexts.some((c) => c.name === context));
  if (!subdomain) return { mounted: false };
  // An api with hand-written routes alone serves those routes and nothing else.
  const covering = apisServedBy(d as DeployableIR, sys.apis).filter(
    (a) => a.sourceModule === subdomain.name,
  );
  if (covering.length === 0) return { mounted: false };
  const slots: string[] = [];
  const standing: string[] = [];
  for (const api of covering) {
    standing.push(...(api.baseReadSlots ?? []));
    for (const route of api.routes) {
      const slot = explicitRouteSlot(route);
      if (standsForWorkflowStart(route, contexts) || standsForBaseRead(route, contexts)) {
        standing.push(slot);
        continue;
      }
      if (!slots.includes(slot)) slots.push(slot);
    }
  }
  return { mounted: true, api: covering[0]!.name, slots, standing };
}

/** The contexts `d` hosts, as it mounts them: an aggregate of a context no
 *  served api covers is marked `derivedSurface: "unmounted"`, and a covered
 *  context yields the slots of the explicit routes `d` mounts — not those of
 *  an api another deployable serves.  The view is idempotent. */
export function mountedSurfaceView<
  C extends SurfaceContext & {
    readonly aggregates: readonly AggregateIR[];
    readonly explicitRouteSlots?: string[];
    readonly derivedSurface?: "unmounted" | { readonly api: string };
  },
>(
  d: Pick<DeployableIR, "serves"> & Partial<Pick<DeployableIR, "platform">>,
  sys: { readonly apis: readonly ApiIR[]; readonly subdomains: readonly SubdomainWithContexts[] },
  contexts: readonly C[],
): C[] {
  // A live target answers only written routes; a frozen one still mounts every
  // derived route no written route claims.
  const writtenOnly = answersWrittenRoutesOnly(d.platform);
  return contexts.map((ctx) => {
    const surface = derivedSurfaceOf(d, sys, ctx.name, contexts);
    if (surface.mounted) {
      return {
        ...ctx,
        derivedSurface: {
          api: surface.api,
          ...(writtenOnly ? { writtenRoutes: surface.standing } : {}),
        },
        explicitRouteSlots: [...surface.slots],
        aggregates: ctx.aggregates.map((a) => ({
          ...a,
          derivedSurface: servedPerContext(a) ? ("unmounted" as const) : { api: surface.api },
        })),
      };
    }
    return {
      ...ctx,
      derivedSurface: "unmounted" as const,
      aggregates: ctx.aggregates.map((a) => ({ ...a, derivedSurface: "unmounted" as const })),
    };
  });
}

/** Whether a context, as a deployable mounts it, answers the derived route on
 *  `method` + absolute `path`: a context no served api covers answers none
 *  (every route needs a served api), and an explicit `route` on the same slot
 *  owns it (D-EXPLICIT-ROUTE-WINS).  The history, projection and workflow
 *  reads ask this one question, on every target that emits them and in the
 *  reference OpenAPI document, so a route is on the wire exactly where it is
 *  served. */
export function servesDerivedRoute(
  ctx: {
    readonly derivedSurface?:
      | "unmounted"
      | { readonly api: string; readonly writtenRoutes?: readonly string[] };
    readonly explicitRouteSlots?: readonly string[];
  },
  method: string,
  path: string,
  /** No route can be written for this read, so every target keeps deriving it. */
  unwritable = false,
): boolean {
  if (ctx.derivedSurface === "unmounted") return false;
  const slot = routeSlot(method, path);
  const written = ctx.derivedSurface?.writtenRoutes;
  if (written !== undefined && !unwritable) return written.includes(slot);
  return !(ctx.explicitRouteSlots ?? []).includes(slot);
}

/** A query-time projection with a parameter a query string does not carry
 *  (`isQueryStringType`): a body cannot pass it on, so no handler and no route
 *  can be written for it. */
export function isUnwritableProjectionRead(p: {
  readonly query?: unknown;
  readonly params?: readonly { readonly type: TypeIR }[];
}): boolean {
  return p.query !== undefined && (p.params ?? []).some((q) => !isQueryStringType(q.type));
}

/** A context as the surface reads it: its name, and what a sent record
 *  resolves against where the caller has it. */
type SurfaceContext = { readonly name: string } & Partial<
  Pick<BoundedContextIR, "payloads" | "commandHandlers" | "queryHandlers" | "workflows">
>;

function standsForBaseRead(
  route: ApiIR["routes"][number],
  contexts: readonly SurfaceContext[],
): boolean {
  const ctx = contexts.find((c) => c.name === routeContext(route));
  // A surface context with no aggregates has no base to read.
  return ctx !== undefined && "aggregates" in ctx && isBaseReadRoute(route, ctx as never);
}

function standsForWorkflowStart(
  route: ApiIR["routes"][number],
  contexts: readonly SurfaceContext[],
): boolean {
  const ctx = contexts.find((c) => c.name === routeContext(route));
  if (!ctx?.workflows) return false;
  const bus = {
    name: ctx.name,
    payloads: ctx.payloads ?? [],
    commandHandlers: ctx.commandHandlers ?? [],
    queryHandlers: ctx.queryHandlers ?? [],
    workflows: ctx.workflows,
  };
  return startedWorkflow(route, bus) !== undefined;
}
