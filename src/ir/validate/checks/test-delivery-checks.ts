// `settle`, `toPark` and `fail send` act on the running backends' listeners, so
// they belong to a `test e2e` against a backend, not a ui block; a `fail send`
// must name a record some workflow sends, or nothing would ever fail.

import { diagMessage } from "../../../diagnostics/messages.js";
import { deliveryTests, failedRecords, sentRecordNames } from "../../plan/test-delivery.js";
import type { LoomModel, TestStmtIR } from "../../types/loom-ir.js";
import { eachBody } from "../../util/bodies.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateTestDelivery(loom: LoomModel, diags: LoomDiagnostic[]): void {
  const lines = new Map<unknown, readonly TestStmtIR[]>();
  eachBody(loom, {}, (b) => {
    if (b.kind === "e2e-test" && b.form === "test") lines.set(b.decl, b.stmts);
  });
  for (const sys of loom.systems) {
    // A fullstack block lowers once per kind; report each block once.
    const seen = new Set<string>();
    for (const t of deliveryTests(sys)) {
      if (seen.has(t.name)) continue;
      seen.add(t.name);
      const source = `${sys.name}/${t.name}`;
      if (t.kind === "ui") {
        diags.push({
          severity: "error",
          code: "loom.settle-placement",
          source,
          message: diagMessage("loom.settle-placement", { test: t.name }),
        });
        continue;
      }
      for (const line of lines.get(t) ?? []) {
        if (line.kind !== "fail-send" || failedRecords(sys, line).length > 0) continue;
        diags.push({
          severity: "error",
          code: "loom.settle-fail-send-unknown",
          source,
          message: diagMessage("loom.settle-fail-send-unknown", {
            record: line.context ? `${line.context}.${line.record}` : line.record,
            known: [...sentRecordNames(sys)].join(", ") || "none",
          }),
        });
      }
    }
  }
}
