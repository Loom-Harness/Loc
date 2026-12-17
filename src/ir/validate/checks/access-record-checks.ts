// The access record (`src/ir/plan/access-record.ts`): a system that lets a
// caller switch the operating tenant outside its own top-level tenant declares the
// aggregate that records the switch, and that aggregate is where the gate can
// write it.
//
//   loom.access-record-required          switching outside the top tenant is
//                                        possible and no aggregate is the access record
//   loom.access-record-not-tenant-owned  the access record is not `tenantOwned`
//   loom.access-record-wrong-context     the access record is not in the
//                                        tenancy registry's context

import { diagMessage } from "../../../diagnostics/messages.js";
import { accessRecord, switchLeavesHomeOrg } from "../../plan/access-record.js";
import type { SystemIR } from "../../types/loom-ir.js";
import { registryContextName } from "../../util/current-tenant.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateAccessRecord(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const plan = accessRecord(sys);
  const registry = sys.tenancy?.registryName;
  if (!plan) {
    if (registry !== undefined && switchLeavesHomeOrg(sys)) {
      diags.push({
        severity: "error",
        code: "loom.access-record-required",
        message: diagMessage("loom.access-record-required", { registry }),
        source: registry,
      });
    }
    return;
  }
  const { aggregate, context } = plan;
  const source = `${context.name}/${aggregate.name}`;
  if (!aggregate.capabilities?.includes("tenantOwned")) {
    diags.push({
      severity: "error",
      code: "loom.access-record-not-tenant-owned",
      message: diagMessage("loom.access-record-not-tenant-owned", { name: aggregate.name }),
      source,
      origin: aggregate.origin,
    });
  }
  const registryContext = registryContextName(sys);
  if (registry !== undefined && registryContext !== undefined && registryContext !== context.name) {
    diags.push({
      severity: "error",
      code: "loom.access-record-wrong-context",
      message: diagMessage("loom.access-record-wrong-context", {
        name: aggregate.name,
        context: context.name,
        registry,
        registryContext,
      }),
      source,
      origin: aggregate.origin,
    });
  }
}
