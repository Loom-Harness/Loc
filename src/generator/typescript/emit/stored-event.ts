// The read conversion of a stored event's `jsonb` payload, shared by the two
// node ORMs' mappings of a built-in aggregate over the outbox table.

import { letterEvents } from "../../../ir/plan/letter-events.js";
import { eventPayloadMasks } from "../../../ir/plan/mask-points.js";
import { eventKey } from "../../../ir/util/event-key.js";
import { forApiRead } from "../../../ir/util/wire-access.js";
import { jsGlobal } from "../../_imports/ts.js";
import { renderModuleExpr } from "../render-module-expr.js";
import { T, TT } from "../ts-symbols.js";

/** The context whose dead letters a mapping over the outbox reads. */
export type LetterHolder = Parameters<typeof letterEvents>[0];

/** The function (`(v) => …`, as source) that turns the driver's value of a
 *  stored event into the value a caller reads.  It shows the `type` and the fields a read
 *  discloses of the event as this app declares it (`letterEvents`), and nothing else: not
 *  what the runtime keeps in the column, nor a field of another version of the app, whose
 *  access nobody here knows.  It redacts each `mask unless` field unless the caller passes
 *  the field's predicate (`eventPayloadMasks`).  A read with no caller redacts every
 *  masked field. */
export function storedEventReader(holder: LetterHolder): string {
  const events = letterEvents(holder).map((e) => ({ ...e, name: eventKey(holder.name, e.name) }));
  const shown = JSON.stringify(
    events.map((e) => [e.name, forApiRead(e.fields).map((f) => f.name)]),
  );
  const arms = eventPayloadMasks({ events }).map((m) => {
    const lines = m.fields.map((f) => {
      const pred = renderModuleExpr(f.pred, { thisName: "this", principalExpr: "currentUser" });
      return `if (!(currentUser !== null && (${pred}))) c[${JSON.stringify(f.name)}] = null;`;
    });
    return `if (c.type === ${JSON.stringify(m.event)}) { ${lines.join(" ")} }`;
  });
  const redact =
    arms.length > 0
      ? `let currentUser: ${TT.User} | null = null; try { currentUser = ${T.requireCurrentUser}(); } catch { currentUser = null; } ${arms.join(" else ")} `
      : "";
  return `(v) => { const o = ((typeof v === "string" ? JSON.parse(v) : v) ?? {}) as Record<string, unknown>; const c: Record<string, unknown> = { type: o.type }; for (const f of new ${jsGlobal("Map")}<unknown, readonly string[]>(${shown} as [string, string[]][]).get(o.type) ?? []) if (o[f] !== undefined) c[f] = o[f]; ${redact}return c; }`;
}
