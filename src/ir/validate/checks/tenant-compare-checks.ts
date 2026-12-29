// `loom.tenant-compare-unfollowed`: a compare the rule "a missing claim never grants
// anything" cannot be written into (`plan/absent-claims.ts`), so the author says it.
// `loom.current-user-claim-argument`: a read handed a claim the caller may lack, which would
// find the rows that hold no value.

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
    const where = `'${path.join(".") || context}'`;
    switch (why) {
      case "repeated":
        diags.push({
          severity: "error",
          code: "loom.tenant-compare-unfollowed",
          message: diagMessage("loom.tenant-compare-unfollowed#repeated", { where, compare: text }),
          ...at,
        });
        break;
      case "inside":
        diags.push({
          severity: "error",
          code: "loom.tenant-compare-unfollowed",
          message: diagMessage("loom.tenant-compare-unfollowed#inside", { where, compare: text }),
          ...at,
        });
        break;
      case "carried":
        diags.push({
          severity: "error",
          code: "loom.tenant-compare-unfollowed",
          message: diagMessage("loom.tenant-compare-unfollowed#carried", { where, compare: text }),
          ...at,
        });
        break;
      case "argument":
        diags.push({
          severity: "error",
          code: "loom.current-user-claim-argument",
          message: diagMessage("loom.current-user-claim-argument", { where, argument: text }),
          ...at,
        });
        break;
    }
  }
}
