// The `in { tenant: <name>, reason: "…" }` test line: the operating context of the
// requests after it.  `tenant` names a `let` bound above the line (the record a
// create returned, or an id), else a row of the registry's `seed` block by its
// label; a name that is neither is an error, as is the line outside a
// `test e2e` against a backend.

import { diagMessage } from "../../../diagnostics/messages.js";
import { seededOrgId } from "../../plan/tenant-source.js";
import type { DeclaredSystemIR, LoomModel, TestIR, TestStmtIR } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { testView } from "../../util/tenancy-view.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type TenantContext = Extract<TestStmtIR, { kind: "org-context" }>;

const tenantContextsOf = (statements: readonly TestStmtIR[]): TenantContext[] =>
  statements.filter((s): s is TenantContext => s.kind === "org-context");

export function validateTestTenantContexts(loom: LoomModel, diags: LoomDiagnostic[]): void {
  for (const c of allContexts(loom)) {
    for (const t of c.tests as TestIR[]) {
      if (tenantContextsOf(t.statements).length === 0) continue;
      diags.push({
        severity: "error",
        code: "loom.tenancy-test-tenant-context-placement",
        source: `${c.name}/${t.name}`,
        message: diagMessage("loom.tenancy-test-tenant-context-placement", { test: t.name }),
      });
    }
  }
  for (const sys of loom.systems) validateE2E(sys, diags);
}

function validateE2E(declared: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const seen = new Set<string>();
  for (const t of declared.e2eTests) {
    const sys = testView(declared, t);
    const lines = tenantContextsOf(t.statements);
    if (lines.length === 0) continue;
    const source = `${sys.name}/${t.name}`;
    if (seen.has(source)) continue;
    seen.add(source);
    if (t.kind === "ui") {
      diags.push({
        severity: "error",
        code: "loom.tenancy-test-tenant-context-placement",
        source,
        message: diagMessage("loom.tenancy-test-tenant-context-placement", { test: t.name }),
      });
      continue;
    }
    // A `let` bound above the line names the tenant it holds, a founded one say.
    const bound = new Set<string>();
    for (const line of t.statements) {
      if (line.kind === "let") bound.add(line.name);
      if (line.kind !== "org-context") continue;
      if (!sys.tenancy) {
        diags.push({
          severity: "error",
          code: "loom.tenancy-test-tenant-no-tenancy",
          source,
          message: diagMessage("loom.tenancy-test-tenant-no-tenancy", { test: t.name }),
        });
        break;
      }
      if (line.org === undefined) {
        diags.push({
          severity: "error",
          code: "loom.tenancy-test-tenant-missing",
          source,
          message: diagMessage("loom.tenancy-test-tenant-missing", { test: t.name }),
        });
      } else if (!bound.has(line.org) && seededOrgId(sys, line.org) === undefined) {
        diags.push({
          severity: "error",
          code: "loom.tenancy-test-tenant-unknown",
          source,
          message: diagMessage("loom.tenancy-test-tenant-unknown", {
            test: t.name,
            tenant: line.org,
            registry: sys.tenancy.registryName,
          }),
        });
      }
    }
  }
}
