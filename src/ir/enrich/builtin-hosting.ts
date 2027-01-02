// Phase ⑥ — a built-in aggregate exists only where a live backend serves it.
//
// The built-in libraries (`src/language/builtin-libraries.ts`) answer a
// built-in's names for every context that uses its feature, so the lowering
// emits the built-in into that context's IR.  Only a live backend renders a
// built-in (the frozen ones take no new rendering), so a context hosted by no
// live backend — a frozen one, or none at all — keeps none of it: not the
// aggregate, not its repository, not its response record.  A model that USES
// a built-in on a frozen backend is refused in phase ⑦
// (`loom.target-frozen-unsupported`), so dropping it here never hides a use.

import { descriptorFor, factsFor } from "../../platform/metadata.js";
import { servedByLiveTargets } from "../../platform/reads-through-apis.js";
import { BUILTIN_AGGREGATES } from "../../util/builtin-aggregates.js";
import type { ApiIR, BoundedContextIR, Platform, SystemIR } from "../types/loom-ir.js";
import { hasSavePreconditions } from "../util/save-preconditions.js";
import { aggregateIsVersioned } from "../util/versioned-capability.js";
import { withWidenedLoads } from "./widened-loads.js";

/** True when `platform` names a live (unfrozen) target. */
export function isLivePlatform(platform: string): boolean {
  return factsFor(platform)?.frozen === false;
}

/** The contexts some live backend deployable of `sys` hosts. */
export function liveHostedContexts(sys: Pick<SystemIR, "deployables">): Set<string> {
  const out = new Set<string>();
  for (const d of sys.deployables) {
    if (!isLivePlatform(d.platform)) continue;
    for (const name of d.contextNames) out.add(name);
  }
  return out;
}

/** Whether only frozen backends host `ctx`: then no observer is rendered, and
 *  what is judged or derived for it reads the lowered view. */
export function onlyFrozenHosted(
  sys: { readonly deployables: readonly { platform: string; contextNames: readonly string[] }[] },
  ctx: string,
): boolean {
  const hosts = sys.deployables.filter((d) => d.contextNames.includes(ctx));
  return hosts.length > 0 && hosts.every((d) => factsFor(d.platform)?.frozen === true);
}

/** Whether the reads of `ctx` answer the live shapes: no frozen backend hosts it.  A
 *  frontend carries the contexts of the backend it targets, and hosts none. */
export function onlyLiveHosted(
  sys: { readonly deployables: readonly { platform: string; contextNames: readonly string[] }[] },
  ctx: string,
): boolean {
  const hosts = sys.deployables.filter(
    (d) => d.contextNames.includes(ctx) && !descriptorFor(d.platform as Platform).isFrontend,
  );
  return servedByLiveTargets(hosts.map((d) => d.platform));
}

/** `ctx` without its built-in declarations unless `live`. */
export function withBuiltinsWhereLive<C extends BoundedContextIR>(ctx: C, live: boolean): C {
  if (live) return ctx;
  const builtins = ctx.aggregates.filter((a) => a.builtin).map((a) => a.name);
  if (builtins.length === 0) return ctx;
  return {
    ...ctx,
    aggregates: ctx.aggregates.filter((a) => !a.builtin),
    repositories: ctx.repositories.filter((r) => !builtins.includes(r.aggregateName)),
    // Its response record, and every record derived over it (`DeadLetter paged`).
    payloads: ctx.payloads.filter((p) => builtinNamesIn(p).length === 0),
  };
}

/** `apis` without the routes that send a record `withBuiltinsWhereLive` drops
 *  from a context.  `routes(of:)` writes a built-in's routes on every host, so
 *  where no live backend hosts the context the route leaves with its record. */
export function withoutDroppedBuiltinRoutes<A extends ApiIR>(
  apis: readonly A[],
  contexts: readonly BoundedContextIR[],
  live: ReadonlySet<string>,
): A[] {
  const dropped = new Set<string>();
  for (const c of contexts) {
    const kept = withBuiltinsWhereLive(c, live.has(c.name)).payloads;
    for (const p of c.payloads) if (!kept.includes(p)) dropped.add(`${c.name}.${p.name}`);
  }
  return apis.map((api) => {
    const routes = api.routes.filter(
      (r) => r.binding.kind !== "send" || !dropped.has(`${r.binding.context}.${r.binding.record}`),
    );
    return routes.length === api.routes.length ? api : { ...api, routes };
  });
}

/** The built-in declaration names (an aggregate, its repository, its response
 *  record) `root` names anywhere in its IR, in a stable order.  A string
 *  literal is text, not a name. */
export function builtinNamesIn(root: unknown): string[] {
  const names = new Set(BUILTIN_AGGREGATES.flatMap((b) => [b.name, b.repository, b.response]));
  const hit = new Set<string>();
  const seen = new Set<unknown>();
  const visit = (v: unknown): void => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    const kind = (v as { kind?: unknown }).kind;
    if (kind === "literal") return;
    // `AuditEntry` is also the name of the history record type (a primitive,
    // or a synthetic entity), not the store.
    if (kind === "primitive" || (v as { declKind?: unknown }).declKind === "synthetic") return;
    for (const [key, child] of Object.entries(v)) {
      // `readGateOf` says which read a refusal belongs to; it reads nothing.
      if (key === "origin" || key === "readGateOf") continue;
      if (typeof child === "string") {
        if (names.has(child)) hit.add(child);
      } else visit(child);
    }
  };
  visit(root);
  return [...hit].sort();
}

/** `ctx` as deployable `d` emits it: a frozen backend never sees a built-in,
 *  even in a context a live backend also serves. */
export function contextForDeployable<C extends BoundedContextIR>(
  ctx: C,
  d: { platform: string },
): C {
  const live = factsFor(d.platform)?.frozen !== true;
  return withWidenedLoads(withReadsBeforeWrites(withBuiltinsWhereLive(ctx, live), live), live);
}

/** `ctx` carrying what a live backend alone does, when `live` (idempotent): the
 *  read-before-write order, and the row version checked beside save-time preconditions. */
export function withReadsBeforeWrites<C extends BoundedContextIR>(ctx: C, live: boolean): C {
  if (!live || ctx.readsBeforeWrites) return ctx;
  const aggregates = ctx.aggregates.map((a) =>
    aggregateIsVersioned(a) && hasSavePreconditions(a)
      ? { ...a, versionBesidePreconditions: true as const }
      : a,
  );
  return { ...ctx, aggregates, readsBeforeWrites: true };
}
