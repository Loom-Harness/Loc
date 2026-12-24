// `permissions.<name>` naming a permission no catalogue declares.
//
// Lowering leaves such a name as the `__unknown_permission__:<name>` literal,
// which types as a string and renders as one no principal holds — a silent
// "always forbidden".  The literal can sit wherever an expression can, so this
// reads the shared model-wide enumeration (`model-exprs.ts`) and never walks
// declarations itself.
//
// One written occurrence is one report.  A gate, filter or default is also
// lowered into the declarations derived from it (`canOItem`, the instance
// reads of a gated workflow, the operations a `policy` rule gates), so
// literals are deduplicated by the source span they were written at.  A copy
// with no span of its own is reported only when no written one names it.
import { diagMessage } from "../../../diagnostics/messages.js";
import type { BoundedContextIR, UiIR } from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import { type ExprVisitor, forEachContextExpr, forEachUiExpr } from "../../util/model-exprs.js";
import type { LoomDiagnostic } from "./diagnostic.js";

const UNKNOWN_PERMISSION_SENTINEL = "__unknown_permission__:";

interface Found {
  name: string;
  /** Read from a `ui`, whose catalogue is every subdomain's. */
  ui: boolean;
  source: string;
  origin: OriginRef | undefined;
  /** The written span, when the literal has one. */
  span: string | undefined;
}

export function validatePermissionRefs(
  contexts: readonly BoundedContextIR[],
  uis: readonly UiIR[],
  diags: LoomDiagnostic[],
): void {
  const found: Found[] = [];
  const collect =
    (ui: boolean, fallback?: OriginRef): ExprVisitor =>
    ({ expr, source }) => {
      if (expr.kind !== "literal" || expr.lit !== "string") return;
      if (!expr.value.startsWith(UNKNOWN_PERMISSION_SENTINEL)) return;
      const o = expr.origin;
      found.push({
        name: expr.value.slice(UNKNOWN_PERMISSION_SENTINEL.length),
        ui,
        source,
        origin: o ?? fallback,
        span: o?.kind === "source" ? `${o.path}:${o.span.start}` : undefined,
      });
    };
  for (const c of contexts) forEachContextExpr(c, collect(false, c.origin));
  for (const ui of uis) forEachUiExpr(ui, collect(true));

  const spans = new Set<string>();
  const written = new Set<string>();
  const report = (f: Found): void => {
    diags.push({
      severity: "error",
      code: "loom.unknown-permission",
      message: f.ui
        ? diagMessage("loom.unknown-permission#ui", { name: f.name })
        : diagMessage("loom.unknown-permission", { name: f.name }),
      source: f.source,
      ...(f.origin ? { origin: f.origin } : {}),
    });
  };
  for (const f of found) {
    if (f.span === undefined || spans.has(f.span)) continue;
    spans.add(f.span);
    written.add(f.name);
    report(f);
  }
  for (const f of found) {
    if (f.span !== undefined || written.has(f.name)) continue;
    written.add(f.name);
    report(f);
  }
}
