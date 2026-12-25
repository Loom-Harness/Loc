// The model root is one type-name namespace shared by every file of the
// project: its value objects, enums and payload records.  A bounded context
// refuses a second declaration of a name per document; the root's declarations
// may come from different files, so they are compared on the merged model.
// (Two value objects, or two enums, are `validateWorkspaceUniqueness`'s.)

import { diagMessage } from "../../../diagnostics/messages.js";
import type { EnrichedLoomModel } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

export function validateRootTypeNames(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  const valueObjects = new Set(loom.rootValueObjects.map((v) => v.name));
  const enums = new Set(loom.rootEnums.map((e) => e.name));

  for (const e of loom.rootEnums) {
    if (!valueObjects.has(e.name)) continue;
    diags.push({
      severity: "error",
      code: "loom.duplicate-enum",
      source: `enum ${e.name}`,
      origin: e.origin,
      message: diagMessage("loom.duplicate-enum#value-object", { name: e.name }),
    });
  }

  const seen = new Set<string>();
  for (const p of loom.rootPayloads) {
    const peer = valueObjects.has(p.name) ? "value object" : enums.has(p.name) ? "enum" : undefined;
    if (seen.has(p.name)) {
      diags.push({
        severity: "error",
        code: "loom.payload-name-conflict",
        source: `payload ${p.name}`,
        message: diagMessage("loom.payload-name-conflict#duplicate-payload-at-root", {
          name: p.name,
        }),
      });
    } else if (peer) {
      diags.push({
        severity: "error",
        code: "loom.payload-name-conflict",
        source: `payload ${p.name}`,
        message: diagMessage("loom.payload-name-conflict#root-collides", {
          name: p.name,
          peer,
        }),
      });
    }
    seen.add(p.name);
  }
}
