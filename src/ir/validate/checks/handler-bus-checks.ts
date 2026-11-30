// A `command` / `query` record has at most one handler.
//
// The bus dispatches a record to the one declaration that catches it
// (`handlerFor` in `../../plan/command-bus.ts`).  Two catchers leave the
// dispatch undecided, so a second handler is refused for every record, whether
// or not a route sends it.  A record with no handler is a pure contract record
// and stays legal; sending one is refused at the route
// (`loom.route-send-handler`).

import { diagMessage } from "../../../diagnostics/messages.js";
import { handlersOf } from "../../plan/command-bus.js";
import type { BoundedContextIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateOneHandlerPerRecord(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const p of ctx.payloads) {
    if (p.kind !== "command" && p.kind !== "query") continue;
    const catchers = handlersOf(ctx, p.name);
    if (catchers.length < 2) continue;
    diags.push({
      severity: "error",
      code: "loom.handler-duplicate",
      message: diagMessage("loom.handler-duplicate", {
        kind: p.kind,
        record: p.name,
        handlers: catchers.map((c) => c.handler.name).join("', '"),
      }),
      source: `${ctx.name}/${p.name}`,
    });
  }
}
