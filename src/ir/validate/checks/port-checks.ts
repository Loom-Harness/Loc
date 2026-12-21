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
//   loom.port-unbound / loom.port-ambiguous — a backend deployable hosting a
//     context that declares a port binds exactly one adapter to it in its
//     `adapters:` list (`portBinding`).
//   loom.adapter-port-not-hosted, loom.adapter-setting-type,
//     loom.adapter-use-not-rest — an adapter's port is hosted where it is
//     bound, its settings are scalars an environment variable carries, and
//     its `use:` storage is a `restApi`, whose base URL it receives.
//
// A port's `T or E` result must be matched like any other; that is
// `loom.unhandled-result`, which reads the call's typed result.

import { diagMessage } from "../../../diagnostics/messages.js";
import { backendPlatformNames } from "../../../platform/metadata.js";
import { portBinding, portCallOf } from "../../plan/index.js";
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

const SETTING_TYPES: ReadonlySet<string> = new Set(["string", "int", "bool"]);

/** The binding rules of `adapters:` and `adapter` declarations:
 *  `loom.port-unbound` / `loom.port-ambiguous` per hosted port,
 *  `loom.adapter-port-not-hosted` for an adapter whose port the deployable does
 *  not host, `loom.adapter-setting-type` for a setting env cannot carry, and
 *  `loom.adapter-use-not-rest` for a `use:` storage that is not a `restApi`. */
export function validatePortBindings(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const backends = new Set(backendPlatformNames());
  for (const a of sys.adapters ?? []) {
    for (const p of a.params) {
      const t = p.type.kind === "optional" ? p.type.inner : p.type;
      if (t.kind === "primitive" && SETTING_TYPES.has(t.name)) continue;
      diags.push({
        severity: "error",
        code: "loom.adapter-setting-type",
        message: diagMessage("loom.adapter-setting-type", { adapter: a.name, setting: p.name }),
        source: a.name,
      });
    }
    const use = a.use && sys.storages.find((st) => st.name === a.use);
    if (use && use.type !== "restApi") {
      diags.push({
        severity: "error",
        code: "loom.adapter-use-not-rest",
        message: diagMessage("loom.adapter-use-not-rest", {
          adapter: a.name,
          storage: use.name,
          type: use.type,
        }),
        source: a.name,
      });
    }
  }
  for (const d of sys.deployables) {
    if (!backends.has(d.platform)) continue;
    const bindings = portBinding(sys, d);
    for (const b of bindings) {
      const port = `${b.context}.${b.port.name}`;
      if (b.adapters.length === 1) continue;
      diags.push(
        b.adapters.length === 0
          ? {
              severity: "error",
              code: "loom.port-unbound",
              message: diagMessage("loom.port-unbound", { deployable: d.name, port }),
              source: `${b.context}/${b.port.name}`,
            }
          : {
              severity: "error",
              code: "loom.port-ambiguous",
              message: diagMessage("loom.port-ambiguous", {
                deployable: d.name,
                port,
                adapters: b.adapters.map((a) => `'${a.name}'`).join(", "),
              }),
              source: `${b.context}/${b.port.name}`,
            },
      );
    }
    const bound = new Set(bindings.flatMap((b) => b.adapters.map((a) => a.name)));
    for (const name of d.adapterNames ?? []) {
      if (bound.has(name)) continue;
      const a = (sys.adapters ?? []).find((x) => x.name === name);
      if (!a) continue;
      diags.push({
        severity: "error",
        code: "loom.adapter-port-not-hosted",
        message: diagMessage("loom.adapter-port-not-hosted", {
          deployable: d.name,
          adapter: name,
          port: `${a.context}.${a.port}`,
        }),
        source: d.name,
      });
    }
  }
}
