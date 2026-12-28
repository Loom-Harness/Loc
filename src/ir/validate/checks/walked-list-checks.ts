// A loop in an operation leaves the list it walks alone (`walkedListWrites`).

import { diagMessage } from "../../../diagnostics/messages.js";
import { walkedListWrites } from "../../plan/walked-lists.js";
import type { BoundedContextIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { writtenName } from "../../util/written-name.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateWalkedLists(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  eachContextBody(ctx, {}, (b) => {
    if (b.form !== "stmts" || !b.aggregate) return;
    for (const { loop, list, how } of walkedListWrites(b.aggregate, b.stmts)) {
      diags.push({
        severity: "error",
        code: "loom.for-changes-list",
        message: diagMessage("loom.for-changes-list", {
          loop: writtenName(loop),
          list,
          how:
            how.kind === "writes"
              ? "writes that list"
              : `${how.kind} '${how.name}', which writes that list`,
        }),
        source: b.source,
        ...(loop.origin ? { origin: loop.origin } : {}),
      });
    }
  });
}
