// The read conversion of a stored event's `jsonb` payload, shared by the two
// node ORMs' mappings of a built-in aggregate over the outbox table.

import { eventHiddenFields, eventPayloadMasks } from "../../../ir/plan/mask-points.js";
import type { EventIR } from "../../../ir/types/loom-ir.js";
import { eventKey } from "../../../ir/util/event-key.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { NODE_MODULES } from "../layout.js";
import { renderModuleExpr } from "../render-module-expr.js";
import { TT } from "../ts-symbols.js";

/** The one context whose events a mapping over the outbox reads. */
export interface StoredEventHolder {
  readonly name: string;
  readonly events: readonly EventIR[];
}

/** The function (`(v) => …`, as source) that turns the driver's value of a
 *  stored event into the value a caller reads.  `holder` is the context whose events
 *  the rows deliver, each by the name it is stored by.  It drops `keys` (the runtime's own) and the fields
 *  no read discloses (`eventHiddenFields`), and redacts each `mask unless` field of the event the object names in
 *  its `type`, unless the viewer passes the field's predicate
 *  (`eventPayloadMasks`).  No caller is in sight of a column, so it answers what nobody
 *  may read hidden, and the repository asks again for its own (`payloadFor`). */
export function storedEventReader(keys: readonly string[], holder: StoredEventHolder): string {
  const events = holder.events.map((e) => ({ ...e, name: eventKey(holder.name, e.name) }));
  const del = (k: string): string => `delete c[${JSON.stringify(k)}];`;
  const drop = [
    ...keys.map(del),
    ...eventHiddenFields({ events }).map(
      (h) => `if (c.type === ${JSON.stringify(h.event)}) { ${h.fields.map(del).join(" ")} }`,
    ),
  ].join(" ");
  const arms = eventPayloadMasks({ events }).map((m) => {
    const lines = m.fields.map((f) => {
      const pred = renderModuleExpr(f.pred, { thisName: "this", principalExpr: "currentUser" });
      return `if (!(currentUser !== null && (${pred}))) c[${JSON.stringify(f.name)}] = null;`;
    });
    return `if (c.type === ${JSON.stringify(m.event)}) { ${lines.join(" ")} }`;
  });
  const shown =
    arms.length > 0
      ? `return ${ref(tsNamed(NODE_MODULES.maskedPayload, "maskedPayload"))}(c, (c, currentUser: ${TT.User} | null) => { ${arms.join(" else ")} });`
      : "return c;";
  return `(v) => { const o = typeof v === "string" ? JSON.parse(v) : v; if (o === null || typeof o !== "object" || Array.isArray(o)) return o; const c = { ...(o as Record<string, unknown>) }; ${drop} ${shown} }`;
}
