// ---------------------------------------------------------------------------
// `loom.action-absent-state-write` — a write to one field of a state that may
// hold no value (`place.row := "B"` on `state { place: Place }`).
//
// The write keeps the other fields as they are, and there are none.  A state of
// a value object or a record holds a value from the start only when it declares
// an initial one, and an optional state may be cleared at any time.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type {
  ComponentIR,
  EnrichedLoomModel,
  PageIR,
  StateFieldIR,
  StmtIR,
  StoreIR,
} from "../../types/loom-ir.js";
import { allHostBodies } from "../../util/bodies.js";
import { walkExprStmtsDeep, walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** Why the state may hold no value, `undefined` when it always holds one. */
function absence(field: StateFieldIR): "optional" | "initial" | undefined {
  if (field.type.kind === "optional") return "optional";
  const startsEmpty = field.type.kind === "valueobject" || field.type.kind === "entity";
  return startsEmpty && field.init === undefined ? "initial" : undefined;
}

function checkHost(
  host: PageIR | ComponentIR | StoreIR,
  where: string,
  diags: LoomDiagnostic[],
): void {
  const absent = new Map<string, "optional" | "initial">();
  for (const f of host.state) {
    const why = absence(f);
    if (why) absent.set(f.name, why);
  }
  if (absent.size === 0) return;
  const reported = new Set<string>();
  const visit = (s: StmtIR): void => {
    if (s.kind !== "assign" && s.kind !== "add" && s.kind !== "remove") return;
    const [state, ...rest] = s.target.segments;
    const why = state === undefined ? undefined : absent.get(state);
    const path = s.target.segments.join(".");
    if (!why || rest.length === 0 || reported.has(path)) return;
    reported.add(path);
    diags.push({
      severity: "error",
      code: "loom.action-absent-state-write",
      message:
        why === "optional"
          ? diagMessage("loom.action-absent-state-write#optional", { path, state })
          : diagMessage("loom.action-absent-state-write#initial", { path, state }),
      source: where,
    });
  };
  allHostBodies(host, (b) => {
    if (b.form === "stmts") for (const s of b.stmts) walkStmtsDeep(s, visit);
    else if (b.form === "expr") walkExprStmtsDeep(b.expr, visit);
  });
}

export function validateAbsentStateWrites(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems) {
    for (const ui of sys.uis) {
      for (const p of ui.pages) checkHost(p, `page '${p.name}'`, diags);
      for (const c of ui.components) checkHost(c, `component '${c.name}'`, diags);
      for (const s of ui.stores) checkHost(s, `store '${s.name}'`, diags);
    }
  }
}
