// `loom.repository-base-read` — a read of an abstract base the base reader
// cannot serve (`ir/plan/base-reads.ts`): a body that is more than the one
// read, any body but a queryHandler's, or a route to it off the base's slot.

import { diagMessage } from "../../../diagnostics/messages.js";
import { baseReadSlot } from "../../plan/base-reads.js";
import { routeContext, routeHandlerName } from "../../plan/route-handler.js";
import type { BoundedContextIR, DeclaredSystemIR } from "../../types/loom-ir.js";
import { aggregateSegment, explicitRouteSlot } from "../../util/api-surface.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateBaseReads(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      const bases = new Set(ctx.aggregates.filter((a) => a.isAbstract).map((a) => a.name));
      if (bases.size === 0) continue;
      const refuse = (where: string, base: string): void => {
        diags.push({
          severity: "error",
          code: "loom.repository-base-read",
          message: diagMessage("loom.repository-base-read", {
            where,
            base,
            segment: aggregateSegment(base),
          }),
          source: `${ctx.name}/${where}`,
        });
      };
      for (const h of ctx.queryHandlers ?? []) {
        const slot = baseReadSlot(h, ctx);
        if (slot === undefined) {
          const base = baseReadIn(h, bases);
          if (base !== undefined) refuse(h.name, base);
          continue;
        }
        for (const api of sys.apis) {
          for (const r of api.routes) {
            if (routeContext(r) !== ctx.name || routeHandlerName(r, ctx) !== h.name) continue;
            const base = baseReadIn(h, bases);
            if (base !== undefined && explicitRouteSlot(r) !== slot) refuse(h.name, base);
          }
        }
      }
      for (const [where, body] of otherBodies(ctx)) {
        const base = baseReadIn(body, bases);
        if (base !== undefined) refuse(where, base);
      }
    }
  }
}

function otherBodies(ctx: BoundedContextIR): [string, unknown][] {
  return [
    ...ctx.commandHandlers.map((h): [string, unknown] => [h.name, h]),
    ...ctx.workflows.map((w): [string, unknown] => [w.name, w]),
    ...ctx.domainServices.map((s): [string, unknown] => [s.name, s]),
  ];
}

/** The abstract base a repository read anywhere in `root` names. */
function baseReadIn(root: unknown, bases: ReadonlySet<string>): string | undefined {
  if (root === null || typeof root !== "object") return undefined;
  const node = root as {
    aggName?: unknown;
    aggregate?: unknown;
    callKind?: unknown;
    repoRead?: unknown;
  };
  const named =
    node.aggName ??
    (node.callKind === "repo-read"
      ? (node.repoRead as { aggregate?: unknown }).aggregate
      : undefined);
  if (typeof named === "string" && bases.has(named)) return named;
  for (const [key, child] of Object.entries(root)) {
    if (key === "origin") continue;
    const hit = baseReadIn(child, bases);
    if (hit !== undefined) return hit;
  }
  return undefined;
}
