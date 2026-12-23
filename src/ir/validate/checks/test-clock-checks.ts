// The `advance <duration>` test line moves the clock of the running backends, so
// it belongs to a `test e2e` against a backend: a unit test has no running
// runtime (`loom.e2e-advance-placement`, AST), and a ui block drives a browser.

import { diagMessage } from "../../../diagnostics/messages.js";
import { movingTests } from "../../plan/test-clock.js";
import type { LoomModel } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateTestClock(loom: LoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems) {
    // A fullstack block lowers once per kind; report each block once.
    const seen = new Set<string>();
    for (const t of movingTests(sys)) {
      if (t.kind !== "ui" || seen.has(t.name)) continue;
      seen.add(t.name);
      diags.push({
        severity: "error",
        code: "loom.e2e-advance-placement",
        source: `${sys.name}/${t.name}`,
        message: diagMessage("loom.e2e-advance-placement", { test: t.name }),
      });
    }
  }
}
