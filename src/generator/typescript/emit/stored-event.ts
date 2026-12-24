// The read conversion of a stored event's `jsonb` payload, shared by the two
// node ORMs' mappings of a built-in aggregate over the outbox table.

import type { EventPayloadMask } from "../../../ir/plan/mask-points.js";
import { renderTsExpr } from "../render-expr.js";
import { TT } from "../ts-symbols.js";

/** The function (`(v) => …`, as source) that turns the driver's value of a
 *  stored event into the value a caller reads: it drops `keys` (the runtime's
 *  own) and redacts each `mask unless` field of the event the object names in
 *  its `type`, unless the caller passes the field's predicate
 *  (`eventPayloadMasks`).  A read with no caller redacts every masked field.
 *  With masks it calls `requireCurrentUser`, which the module it lands in
 *  imports. */
export function storedEventReader(
  keys: readonly string[],
  masks: readonly EventPayloadMask[],
): string {
  const drop = keys.map((k) => `delete c[${JSON.stringify(k)}];`).join(" ");
  const arms = masks.map((m) => {
    const lines = m.fields.map((f) => {
      const pred = renderTsExpr(f.pred, { thisName: "this", principalExpr: "currentUser" });
      return `if (!(currentUser !== null && (${pred}))) c[${JSON.stringify(f.name)}] = null;`;
    });
    return `if (c.type === ${JSON.stringify(m.event)}) { ${lines.join(" ")} }`;
  });
  const redact =
    arms.length > 0
      ? `let currentUser: ${TT.User} | null = null; try { currentUser = requireCurrentUser(); } catch { currentUser = null; } ${arms.join(" else ")} `
      : "";
  return `(v) => { const o = typeof v === "string" ? JSON.parse(v) : v; if (o === null || typeof o !== "object" || Array.isArray(o)) return o; const c = { ...(o as Record<string, unknown>) }; ${drop} ${redact}return c; }`;
}
