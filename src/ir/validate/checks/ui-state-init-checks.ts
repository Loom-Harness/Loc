// -------------------------------------------------------------------------
// `loom.ui-state-init-read` — a `state { … }` field whose initialiser reads
// through an API handle or an aggregate (`rows: Thing[] = Shop.Thing.all`,
// `it: Thing? = Shop.Thing.byId(id)`).
//
// A state initialiser is a plain value: every frontend evaluates it before the
// first render, and none issues a request from one.  The handle has no value
// in that position, so the shape fails on every target — React writes
// `undefined.Thing.all`, Feliz writes the bare `Shop.Thing.all` into its Elmish
// `init` (FS0039) or stops codegen on the `byId` call.  A read belongs in the
// body, behind a `QueryView`, whose loading / error / data arms are what a
// request needs.
//
// The handle is the unresolved `ref` at the root of the read: lowering leaves
// an api param, an aggregate or a workflow name `refKind: "unknown"` in a value
// position, so the gate keys on exactly that pair — a local (`param`, `let`,
// `store-field`, an enum member) never matches.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { StateFieldIR } from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function checkStateInitReads(
  state: readonly StateFieldIR[],
  where: string,
  handles: ReadonlySet<string>,
  origin: OriginRef | undefined,
  diags: LoomDiagnostic[],
): void {
  for (const field of state) {
    let handle: string | undefined;
    walkExprDeep(field.init, (e) => {
      if (
        handle === undefined &&
        e.kind === "ref" &&
        e.refKind === "unknown" &&
        handles.has(e.name)
      )
        handle = e.name;
    });
    if (handle === undefined) continue;
    diags.push({
      severity: "error",
      code: "loom.ui-state-init-read",
      message: diagMessage("loom.ui-state-init-read", { field: field.name, handle }),
      source: where,
      origin,
    });
  }
}
