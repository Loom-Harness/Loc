// A check that reads a tenant fact runs on a tenancy view, once per view.
//
// With at most one tenancy that is one run over the whole system.  With several,
// a shared context sits in every view, so what a check says about it is said
// once: a finding another view already raised is dropped.

import type {
  DeclaredSystemIR,
  EnrichedDeclaredSystemIR,
  EnrichedSystemIR,
  SystemIR,
} from "../../types/loom-ir.js";
import { tenancyViews } from "../../util/tenancy-view.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** Run `check` on each tenancy view of `sys`, its findings into `diags`. */
export function perTenancy(
  sys: EnrichedDeclaredSystemIR,
  diags: LoomDiagnostic[],
  check: (view: EnrichedSystemIR, diags: LoomDiagnostic[]) => void,
): void;
export function perTenancy(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
  check: (view: SystemIR, diags: LoomDiagnostic[]) => void,
): void;
export function perTenancy(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
  check: (view: never, diags: LoomDiagnostic[]) => void,
): void {
  const run = check as (view: SystemIR, diags: LoomDiagnostic[]) => void;
  const views = tenancyViews(sys);
  if (views.length === 1) {
    run(views[0]!, diags);
    return;
  }
  const said = new Set<string>();
  for (const view of views) {
    const found: LoomDiagnostic[] = [];
    run(view, found);
    for (const d of found) {
      const key = JSON.stringify([d.code, d.severity, d.source, d.message]);
      if (said.has(key)) continue;
      said.add(key);
      diags.push(d);
    }
  }
}
