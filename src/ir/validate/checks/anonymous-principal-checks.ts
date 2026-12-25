// `loom.currentuser-not-in-request-scope#anonymous-route` — `currentUser` read
// on a route answered without sign-in (`anonymousPrincipalReads`,
// `src/ir/plan/anonymous-principal-reads.ts`).

import { diagMessage } from "../../../diagnostics/messages.js";
import { anonymousPrincipalReads } from "../../plan/anonymous-principal-reads.js";
import type { SystemIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateAnonymousPrincipalReads(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const { site, context, routes } of anonymousPrincipalReads(sys)) {
    diags.push({
      severity: "error",
      code: "loom.currentuser-not-in-request-scope",
      message: diagMessage("loom.currentuser-not-in-request-scope#anonymous-route", {
        site,
        routes: [...routes].join(", "),
      }),
      source: `${context.name}/${site}`,
      origin: context.origin,
    });
  }
}
