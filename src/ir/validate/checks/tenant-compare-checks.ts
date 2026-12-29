// `loom.tenant-compare-unfollowed`: a compare the rule "a missing claim never grants
// anything" cannot be written into (`plan/absent-claims.ts`), so the author says it.

import { diagMessage } from "../../../diagnostics/messages.js";
import { unfollowedCompares } from "../../plan/absent-claims.js";
import type { SystemIR } from "../../types/loom-ir.js";
import { printGateExpr } from "../../util/ui-gate.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateTenantCompares(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const reported = new Set<string>();
  for (const { why, context, path, origin, compare } of unfollowedCompares(sys)) {
    const source = [context, ...path].join("/");
    const text = printGateExpr(compare);
    const key = `${why} ${source} ${text}`;
    if (reported.has(key)) continue;
    reported.add(key);
    const at = { source, origin };
    const said = { where: `'${path.join(".") || context}'`, compare: text };
    switch (why) {
      case "repeated":
        diags.push({
          severity: "error",
          code: "loom.tenant-compare-unfollowed",
          message: diagMessage("loom.tenant-compare-unfollowed#repeated", said),
          ...at,
        });
        break;
      case "inside":
        diags.push({
          severity: "error",
          code: "loom.tenant-compare-unfollowed",
          message: diagMessage("loom.tenant-compare-unfollowed#inside", said),
          ...at,
        });
        break;
      case "carried":
        diags.push({
          severity: "error",
          code: "loom.tenant-compare-unfollowed",
          message: diagMessage("loom.tenant-compare-unfollowed#carried", said),
          ...at,
        });
        break;
      case "argument":
        diags.push({
          severity: "error",
          code: "loom.tenant-compare-unfollowed",
          message: diagMessage("loom.tenant-compare-unfollowed#argument", said),
          ...at,
        });
        break;
    }
  }
}
