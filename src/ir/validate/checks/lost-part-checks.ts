// A write through a reference reaches a part the aggregate holds (`lostPartWrites`).

import { diagMessage } from "../../../diagnostics/messages.js";
import { lostPartWrites } from "../../plan/lost-parts.js";
import type { BoundedContextIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateLostPartWrites(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  eachContextBody(ctx, {}, (b) => {
    if (b.form !== "stmts" || !b.aggregate) return;
    for (const { write, name, member, calls } of lostPartWrites(b.aggregate, b.stmts)) {
      diags.push({
        severity: "error",
        code: "loom.part-write-lost",
        message: calls
          ? diagMessage("loom.part-write-lost#call", { name, member })
          : diagMessage("loom.part-write-lost", { name, member }),
        source: b.source,
        ...(write.origin ? { origin: write.origin } : {}),
      });
    }
  });
}
