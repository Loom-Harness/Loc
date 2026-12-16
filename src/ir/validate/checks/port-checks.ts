// Ports (target-language.md §10).
//
//   loom.port-call-placement — a port is called only from the application
//     layer: a command or query handler body or a workflow block, the same
//     positions a resource verb may stand in (`RESOURCE_OP_SITES`).  Anywhere
//     else (an aggregate operation, a domain service, a rule, a fold) there is
//     no adapter in scope.
//   loom.port-type-not-allowed — an aggregate or entity part does not cross a
//     port: an adapter gets and answers records, enums, ids, scalars and
//     `bytes`, never a stored row.
//   loom.port-unbound — a backend deployable hosting a context that declares a
//     port binds one adapter to it in its `adapters:` list.
//
// A port's `T or E` result must be matched like any other; that is
// `loom.unhandled-result`, which reads the call's typed result.

import { diagMessage } from "../../../diagnostics/messages.js";
import { backendPlatformNames } from "../../../platform/metadata.js";
import { portCallOf } from "../../plan/index.js";
import type { BoundedContextIR, ExprIR, SystemIR, TypeIR } from "../../types/loom-ir.js";
import { forEachContextExpr } from "../../util/model-exprs.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { resourceOpSitePolicy } from "./resource-op-positions.js";

/** The stored row (an aggregate, entity part, workflow instance or projection)
 *  a type carries, at any depth; a record (`payload`, `error`, …) is not one. */
const STORED: ReadonlySet<string> = new Set(["aggregate", "part", "workflow", "projection"]);
function storedRowIn(t: TypeIR | undefined): string | undefined {
  if (!t) return undefined;
  switch (t.kind) {
    case "entity":
      return STORED.has(t.declKind) ? t.name : undefined;
    case "array":
      return storedRowIn(t.element);
    case "optional":
      return storedRowIn(t.inner);
    case "union":
      for (const v of t.variants) {
        const hit = storedRowIn(v);
        if (hit) return hit;
      }
      return undefined;
    case "genericInstance":
      return storedRowIn(t.arg);
    default:
      return undefined;
  }
}

export function validatePortContext(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const port of ctx.ports) {
    for (const op of port.operations) {
      const types = [
        ...op.params.map((p) => ({ where: `parameter '${p.name}'`, t: p.type })),
        { where: "result", t: op.returnType },
      ];
      for (const { where, t } of types) {
        const row = storedRowIn(t);
        if (!row) continue;
        diags.push({
          severity: "error",
          code: "loom.port-type-not-allowed",
          message: diagMessage("loom.port-type-not-allowed", {
            port: port.name,
            op: op.name,
            where,
            row,
          }),
          source: `${ctx.name}/${port.name}`,
          origin: ctx.origin,
        });
      }
    }
  }
  const seen = new Set<ExprIR>();
  const prefix = `${ctx.name}/`;
  forEachContextExpr(ctx, ({ expr, source, site }) => {
    const ref = portCallOf(expr);
    if (!ref || seen.has(expr)) return;
    seen.add(expr);
    const policy = resourceOpSitePolicy(site);
    if (policy.verdict === "legal") return;
    const location = source.startsWith(prefix) ? source.slice(prefix.length) : source;
    const what = policy.verdict === "refused" ? policy.what : "a projection fold";
    diags.push({
      severity: "error",
      code: "loom.port-call-placement",
      message: diagMessage("loom.port-call-placement", {
        call: `${ref.port}.${ref.op}`,
        location: `${location} (${what})`,
      }),
      source: `${ctx.name}/${location}`,
      origin: ctx.origin,
    });
  });
}

/** `loom.port-unbound`: every port of every context a backend deployable
 *  hosts needs an adapter in that deployable's `adapters:`. */
export function validatePortBindings(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const backends = new Set(backendPlatformNames());
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const sd of sys.subdomains) for (const c of sd.contexts) ctxByName.set(c.name, c);
  for (const d of sys.deployables) {
    if (!backends.has(d.platform)) continue;
    for (const name of d.contextNames) {
      const ctx = ctxByName.get(name);
      for (const port of ctx?.ports ?? []) {
        diags.push({
          severity: "error",
          code: "loom.port-unbound",
          message: diagMessage("loom.port-unbound", {
            deployable: d.name,
            port: `${name}.${port.name}`,
          }),
          source: `${name}/${port.name}`,
          origin: ctx?.origin,
        });
      }
    }
  }
}
