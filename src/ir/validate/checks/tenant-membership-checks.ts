// A tenant membership aggregate writes the founder's membership when the tenancy registry
// founds an org, by listening to the event the registry's `create` raises.
//
//   loom.tenant-membership-registry-not-founding
//                                   the tenancy registry has no `create` that
//                                   raises `<Registry>Founded` (no create at
//                                   all, or a `crudish` one that emits nothing)

import { diagMessage } from "../../../diagnostics/messages.js";
import { membershipFoundedEventName } from "../../../util/principal.js";
import { membershipRole } from "../../plan/membership-role.js";
import type { StmtIR, SystemIR } from "../../types/loom-ir.js";
import { walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateTenantMembership(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const plan = membershipRole(sys);
  const registryName = sys.tenancy?.registryName;
  if (!plan || registryName === undefined) return;
  const event = membershipFoundedEventName(registryName);
  for (const sub of sys.subdomains) {
    for (const ctx of sub.contexts) {
      const registry = ctx.aggregates.find((a) => a.name === registryName);
      if (!registry) continue;
      let founds = false;
      for (const create of registry.creates) {
        for (const top of create.statements) {
          walkStmtsDeep(top, (s: StmtIR) => {
            if (s.kind === "emit" && s.eventName === event) founds = true;
          });
        }
      }
      if (founds) continue;
      diags.push({
        severity: "error",
        code: "loom.tenant-membership-registry-not-founding",
        message: diagMessage("loom.tenant-membership-registry-not-founding", {
          name: plan.aggregate.name,
          registry: registryName,
          event,
        }),
        source: `${ctx.name}/${registryName}`,
        origin: registry.origin,
      });
    }
  }
}
