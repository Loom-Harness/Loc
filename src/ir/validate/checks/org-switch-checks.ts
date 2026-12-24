// `OrgSwitch {}` — the two routes it names (`src/ir/plan/tenant-switch.ts`), and
// the tenant source the switcher can drive.

import { diagMessage } from "../../../diagnostics/messages.js";
import { LINK_TENANT_PARAM } from "../../../util/principal.js";
import { linkOnlyRoutes } from "../../plan/link-tenant.js";
import { orgSwitchCallsOf, planOrgSwitch } from "../../plan/org-switch.js";
import { tenantSourceOf } from "../../plan/tenant-source.js";
import type { SystemIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { mountedUis } from "./ui-framework-checks.js";

export function validateOrgSwitch(sys: SystemIR, diags: LoomDiagnostic[]): void {
  validateLinkTenantParam(sys, diags);
  for (const ui of sys.uis) {
    const calls = orgSwitchCallsOf(ui);
    if (calls.length === 0) continue;
    const source = `${ui.name}/OrgSwitch`;
    const plans = new Set<string>();
    let faulted = false;
    for (const call of calls) {
      const r = planOrgSwitch(sys, call);
      if ("plan" in r) {
        plans.add(
          [r.plan.mine, r.plan.others]
            .map((e) => `${e.pageApiOp.apiName}.${e.pageApiOp.operationId}`)
            .join(" "),
        );
        continue;
      }
      faulted = true;
      diags.push({
        severity: "error",
        code: "loom.ui-tenant-switch-source",
        message:
          r.fault.code === "no-tenancy"
            ? diagMessage("loom.ui-tenant-switch-source#no-tenancy", { ui: ui.name })
            : diagMessage("loom.ui-tenant-switch-source#operand", {
                ui: ui.name,
                operand: r.fault.operand,
                expected: r.fault.expected,
              }),
        source,
      });
    }
    if (!faulted && plans.size > 1) {
      diags.push({
        severity: "error",
        code: "loom.ui-tenant-switch-conflict",
        message: diagMessage("loom.ui-tenant-switch-conflict", { ui: ui.name }),
        source,
      });
    }
    // A path-sourced backend names the tenant in the URL, which the switcher
    // does not drive.
    for (const d of sys.deployables) {
      if (!mountedUis(sys, d).some((m) => m.ui.name === ui.name)) continue;
      const backend = d.targetName ? sys.deployables.find((t) => t.name === d.targetName) : d;
      if (backend && tenantSourceOf(sys, backend)?.kind === "path") {
        diags.push({
          severity: "error",
          code: "loom.ui-tenant-switch-path-tenant",
          message: diagMessage("loom.ui-tenant-switch-path-tenant", {
            ui: ui.name,
            deployable: backend.name,
          }),
          source,
        });
      }
    }
  }
}

/** A link-only route reads \`tenant\` from the query as the tenant switch, so no
 *  route binds its own field to that name. */
function validateLinkTenantParam(sys: SystemIR, diags: LoomDiagnostic[]): void {
  if (!sys.tenancy) return;
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  for (const r of linkOnlyRoutes(sys.apis, contexts, sys.subdomains)) {
    if (!r.queryParams.includes(LINK_TENANT_PARAM)) continue;
    diags.push({
      severity: "error",
      code: "loom.route-tenant-param-reserved",
      message: diagMessage("loom.route-tenant-param-reserved", { api: r.api, path: r.path }),
      source: `${r.api}/${r.operationId}`,
    });
  }
}
