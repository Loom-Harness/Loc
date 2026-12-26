// The DERIVED operation list: every lifted operation of an aggregate or a
// context, enumerated from the model's members whether or not a route is
// written for it.  Only the frozen emitters read it (their output is pinned);
// every live consumer lists the written routes
// (`ir/plan/routed-api-operations.ts`).  `test/system/derived-surface-census.test.ts`
// holds the import list.

import { servedPerContext } from "../../util/builtin-aggregates.js";
import { upperFirst } from "../../util/naming.js";
import { camelId } from "../../util/openapi-ids.js";
import type {
  AggregateIR,
  BoundedContextIR,
  PayloadIR,
  RepositoryIR,
  SystemIR,
} from "../types/loom-ir.js";
import {
  type ApiOperationIR,
  type ApiStatusContext,
  apiStatusContext,
  operationCallName,
  routeSlot,
} from "./api-surface.js";
import { operationNameOf } from "./declared-request.js";
import {
  commandOperation,
  createOperation,
  destroyOperation,
  gateProbeOperation,
  getByIdOperation,
  listOperation,
} from "./operation-shape.js";
import { routeOperationsOf } from "./route-operations.js";

/** Derive every lifted HTTP operation one aggregate exposes.
 *
 *  Ordering mirrors the backends' registration order (static find paths
 *  before `/{id}`), so a consumer that renders this list in order produces a
 *  correctly-shadowing router. */
export function deriveAggregateOperations(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  statuses?: ApiStatusContext,
  /** The context's records: an operation and its permission query go by the
   *  name its declared record states. */
  payloads: readonly PayloadIR[] = [],
): ApiOperationIR[] {
  const named = (op: ApiOperationIR | undefined): ApiOperationIR | undefined => {
    const name = op?.operation?.name;
    if (!op || !name || operationNameOf(payloads, agg, name) !== upperFirst(name)) return op;
    const tokens = op.kind === "gateProbe" ? ["can", name] : [name];
    return { ...op, id: camelId(tokens), idTokens: tokens };
  };
  return [
    createOperation(agg, statuses),
    getByIdOperation(agg, repo, statuses),
    destroyOperation(agg, repo, statuses),
    ...(agg.operations ?? []).flatMap((op) => [
      named(commandOperation(agg, repo, op, statuses)),
      named(gateProbeOperation(agg, repo, op, statuses)),
    ]),
    // Registered last: the root path cannot be shadowed by `/{id}`.
    listOperation(agg, repo, statuses),
  ].filter((op): op is ApiOperationIR => op !== undefined);
}

/** The operations of `ctx` a frozen frontend's client is typed from.  Where apis
 *  write routes into the context and none says `has routes(of: …)` of its
 *  subdomain, only the ones a written route names at their own method and path;
 *  a context no api mentions keeps every declared one. */
export function frozenContractOperations(
  sys: Pick<SystemIR, "apis" | "subdomains">,
  ctx: BoundedContextIR,
): ApiOperationIR[] {
  const all = deriveContextOperations(ctx);
  const subdomain = sys.subdomains.find((s) => s.contexts.some((c) => c.name === ctx.name));
  const covered = sys.apis.some((a) => a.sourceModule === subdomain?.name);
  const written = sys.apis.some((a) => a.routes.some((r) => r.binding.context === ctx.name));
  if (covered || !written) return all;
  const named = new Set(
    sys.apis.flatMap((a) =>
      routeOperationsOf(a.routes, [ctx]).map((r) => `${r.id} ${routeSlot(r.method, r.path)}`),
    ),
  );
  return all.filter((op) => named.has(`${operationCallName(op)} ${routeSlot(op.method, op.path)}`));
}

/** Every lifted operation across a context, aggregate by aggregate.  Threads
 *  the context's `httpStatus` maps so each operation's `errorStatuses` are the
 *  RESOLVED statuses the backend answers, not the unremapped defaults. */
export function deriveContextOperations(ctx: BoundedContextIR): ApiOperationIR[] {
  const statuses = apiStatusContext(ctx);
  const out: ApiOperationIR[] = [];
  for (const agg of ctx.aggregates) {
    // An abstract inheritance base owns the shared table but no HTTP surface —
    // Hono, python and the java contract all skip it wholesale (e.g.
    // `typescript/emit/routes.ts` filters `!a.isAbstract` before mounting), so
    // deriving routes for it would type calls nothing serves.
    if (agg.isAbstract) continue;
    // A built-in several contexts can hold is served by written routes alone.
    if (servedPerContext(agg)) continue;
    const repo = ctx.repositories.find((r) => r.aggregateName === agg.name);
    out.push(...deriveAggregateOperations(agg, repo, statuses, ctx.payloads));
  }
  return out;
}
