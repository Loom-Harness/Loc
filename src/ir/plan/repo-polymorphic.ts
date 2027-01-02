// The routed polymorphic base read — `GET /api/<bases>`.

import { carriesFieldMask } from "../enrich/mask-members.js";
import { baseReadFor, type PolymorphicRead } from "../enrich/read-scope.js";
import type { AggregateIR, BoundedContextIR, FindIR, RouteIR } from "../types/loom-ir.js";
import { type LoweredFindIR, loweredFind } from "../types/lowered.js";
import {
  type ApiOperationIR,
  apiStatusContext,
  routeSlot,
  servedOperations,
} from "../util/api-surface.js";
import { deriveContextOperations } from "../util/derived-operations.js";
import { isMiddleTphBase } from "../util/inheritance.js";
import { camelId, opHandler } from "../util/openapi-ids.js";
import { derivePolymorphicReadOperations } from "../util/operation-shape.js";
import { routedApiOperations } from "../util/routed-api-operations.js";
import { servesDerivedRoute } from "./derived-surface.js";

/** One concrete's list-read gate, as the base read evaluates it. */
export interface PolymorphicReadGate {
  /** The concrete whose own `all` carries the gate. */
  readonly aggregate: string;
  /** That `all` find: its `findLadder` holds the predicate, its name is the
   *  403's `Forbidden: find <name>` label. */
  readonly find: FindIR;
}

/** The concrete list-read gates a polymorphic base read checks before it
 *  loads, in variant order.  The base read answers every concrete's rows, so a
 *  caller who fails ANY concrete's own list gate (an author-written `requires`,
 *  a `policy { read … }` line, or the `denyByDefault` synthesised one) gets the
 *  403 that concrete's own route answers — a pre-load gate, never a row
 *  filter, so the 403 says nothing about which rows exist. */
export function polymorphicReadGates(
  base: AggregateIR,
  ctx: Pick<BoundedContextIR, "aggregates" | "repositories">,
): PolymorphicReadGate[] {
  const read = baseReadFor(base, ctx.aggregates);
  if (!read) return [];
  const out: PolymorphicReadGate[] = [];
  for (const v of read.variants) {
    const all = concreteAll(v.aggregate, ctx);
    const requires = loweredFind(all)?.requires;
    if (all && requires) {
      const find = { ...all, requires } satisfies Partial<LoweredFindIR>;
      out.push({ aggregate: v.aggregate, find });
    }
  }
  return out;
}

/** The concretes whose rows the base read redacts, each through its own
 *  `mask unless` serializer, under the caller's principal. */
export function polymorphicReadMasked(
  base: AggregateIR,
  ctx: Pick<BoundedContextIR, "aggregates">,
): string[] {
  const read = baseReadFor(base, ctx.aggregates);
  if (!read) return [];
  return read.variants
    .map((v) => ctx.aggregates.find((a) => a.name === v.aggregate))
    .filter((a): a is AggregateIR => !!a && carriesFieldMask(a))
    .map((a) => a.name);
}

/** `base`'s polymorphic read when it is routed, else `undefined`.  It is
 *  routed whenever every concrete serves its own list read: each concrete's
 *  gate and mask ride the base route (`polymorphicReadGates`,
 *  `polymorphicReadMasked`).  A frozen deployable's view of the context has none for a
 *  base in the middle of a shared table. */
export function routedPolymorphicRead(
  base: AggregateIR,
  ctx: Pick<BoundedContextIR, "aggregates" | "repositories" | "derivedSurface">,
): PolymorphicRead | undefined {
  if (base.derivedSurface === "unmounted") return undefined;
  if (isMiddleTphBase(base, ctx.aggregates) && !writtenRoutesView(ctx)) return undefined;
  const read = baseReadFor(base, ctx.aggregates);
  if (!read) return undefined;
  return read.variants.every((v) => concreteAll(v.aggregate, ctx)) ? read : undefined;
}

/** Whether `ctx` is the model's own context or a live deployable's view of it. */
const writtenRoutesView = (ctx: Pick<BoundedContextIR, "derivedSurface">): boolean =>
  typeof ctx.derivedSurface !== "object" || ctx.derivedSurface.writtenRoutes !== undefined;

function concreteAll(
  aggregate: string,
  ctx: Pick<BoundedContextIR, "repositories">,
): FindIR | undefined {
  return (ctx.repositories ?? [])
    .find((r) => r.aggregateName === aggregate)
    ?.finds.find((f) => f.name === "all");
}

/** The HTTP reads `base` serves: none when its polymorphic read is unrouted,
 *  else the list read and, under TPH, the by-id read.  The e2e route check,
 *  the e2e renderer and the api clients read this instead of asking whether
 *  the base is routed themselves. */
export function polymorphicReadOperations(
  base: AggregateIR,
  ctx: BoundedContextIR,
): ApiOperationIR[] {
  const read = routedPolymorphicRead(base, ctx);
  // A concrete's list-read gate rides both reads (`readLadder`), so both
  // declare its 403.
  const guarded = polymorphicReadGates(base, ctx).length > 0;
  if (!read) return [];
  const ops = derivePolymorphicReadOperations(base, read.layout, apiStatusContext(ctx), guarded);
  // On a live deployable a base read is a written route, so the name it has on the
  // wire is its handler's, like every route's.
  const handlers =
    typeof ctx.derivedSurface === "object" ? ctx.derivedSurface.baseReads : undefined;
  return ops.map((op) => {
    const handler = handlers?.[routeSlot(op.method, op.path)];
    if (handler === undefined) return op;
    const idTokens = opHandler(handler);
    return { ...op, idTokens, id: camelId(idTokens) };
  });
}

/** The names a call uses for the reads of the bases in the middle of a shared table, which
 *  no frozen target answers. */
export function middleBaseReadNames(ctx: BoundedContextIR): Set<string> {
  return new Set(
    ctx.aggregates
      .filter((a) => isMiddleTphBase(a, ctx.aggregates))
      .flatMap((a) => polymorphicReadOperations(a, ctx).map((op) => op.callName ?? op.id)),
  );
}

/** Every HTTP operation a context serves: each aggregate's own operations,
 *  then each abstract base's routed polymorphic reads. */
export function contextOperations(ctx: BoundedContextIR): ApiOperationIR[] {
  return [
    ...deriveContextOperations(ctx),
    ...ctx.aggregates.filter((a) => a.isAbstract).flatMap((a) => polymorphicReadOperations(a, ctx)),
  ];
}

/** The derived operations a context answers as its deployable mounts it
 *  (`servesDerivedRoute`).  A live target answers a derived route only where one
 *  is written, so an operation no route was written for — the permission query
 *  of a `when` that looks up other rows — is not among them. */
export function mountedOperations(ctx: BoundedContextIR): ApiOperationIR[] {
  return servedOperations(contextOperations(ctx)).filter((op) =>
    servesDerivedRoute(ctx, op.method, op.path),
  );
}

/** Every aggregate operation a context's written routes serve: each
 *  aggregate's own, then each abstract base's routed polymorphic reads. */
export function routedContextOperations(
  routes: readonly RouteIR[],
  ctx: BoundedContextIR,
): ApiOperationIR[] {
  return [
    ...routedApiOperations(routes, ctx),
    ...ctx.aggregates.filter((a) => a.isAbstract).flatMap((a) => polymorphicReadOperations(a, ctx)),
  ];
}
