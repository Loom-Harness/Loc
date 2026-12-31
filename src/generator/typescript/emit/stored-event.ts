// The read conversion of a stored event's `jsonb` payload, shared by the two
// node ORMs' mappings of a built-in aggregate over the outbox table.

import { eventPayloadMasks } from "../../../ir/plan/mask-points.js";
import type { BoundedContextIR, FieldIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { eventKey } from "../../../ir/util/event-key.js";
import { letterEvents } from "../../../ir/util/letter-events.js";
import { findValueObjectInScope } from "../../../ir/util/reachable-types.js";
import { forApiRead } from "../../../ir/util/wire-access.js";
import { ref } from "../../_imports/symbol.js";
import { jsGlobal, tsNamed } from "../../_imports/ts.js";
import { NODE_MODULES } from "../layout.js";
import { renderModuleExpr } from "../render-module-expr.js";
import { TT } from "../ts-symbols.js";

/** The context whose dead letters a mapping over the outbox reads. */
export type LetterHolder = Parameters<typeof letterEvents>[0] &
  Pick<BoundedContextIR, "enums" | "valueObjects" | "payloads">;

/** What a read shows of a stored value: `SCALAR` is text, a number or a truth value and
 *  never an object, `WHOLE` an object the model does not look into, and anything else the
 *  name of a shape. */
const SCALAR = "";
const WHOLE = "*";
type Shape = readonly [field: string, shown: string][];

/** The shapes a read shows of the stored events of `holder` and of the values inside them,
 *  by name.  An event is named as it is stored; a value or a record by where it is declared. */
function shownShapes(holder: LetterHolder): [string, Shape][] {
  const shapes = new Map<string, Shape>();
  const shapeOf = (key: string, fields: readonly FieldIR[], home: string): string => {
    if (shapes.has(key)) return key;
    shapes.set(key, []);
    shapes.set(
      key,
      forApiRead(fields).map((f) => [f.name, shown(f.type, home)]),
    );
    return key;
  };
  const shown = (type: TypeIR, home: string): string => {
    switch (type.kind) {
      case "optional":
        return shown(type.inner, home);
      case "array":
        return shown(type.element, home);
      case "primitive":
        return type.name === "json" || type.name === "File" ? WHOLE : SCALAR;
      case "valueobject": {
        const near = holder.foreignTypes?.find((f) => f.context === home)?.valueObjects;
        const value =
          near?.find((v) => v.name === type.name) ?? findValueObjectInScope(holder, type.name);
        return value ? shapeOf(`${home}/${type.name}`, value.fields, home) : SCALAR;
      }
      case "entity": {
        const record = holder.payloads.find((p) => p.name === type.name);
        return record ? shapeOf(`${home}/${type.name}`, record.fields, home) : SCALAR;
      }
      case "union": {
        // The value says by its `type` which variant it is; a read shows what any has.
        const key = `${home}/${type.variants.map((v) => ("name" in v ? v.name : v.kind)).join("|")}`;
        const variants = type.variants.map((v) => shapes.get(shown(v, home)) ?? []);
        shapes.set(key, [["type", SCALAR], ...variants.flat()]);
        return key;
      }
      case "id":
      case "enum":
      case "genericInstance":
      case "none":
      case "slot":
      case "action":
        return SCALAR;
      default: {
        const _exhaustive: never = type;
        return _exhaustive;
      }
    }
  };
  for (const e of letterEvents(holder)) {
    const key = eventKey(holder.name, e.name);
    const from = holder.foreignTypes?.find((f) =>
      f.events.some((x) => eventKey(f.context, x.name) === key),
    );
    shapeOf(key, e.fields, from?.context ?? holder.name);
  }
  return [...shapes];
}

/** The function (`(v) => …`, as source) that turns the driver's value of a
 *  stored event into the value a caller reads.  It shows the `type` and the fields a read
 *  discloses of the event as this app declares it (`letterEvents`), and nothing else: not
 *  what the runtime keeps in the column, nor a field of another version of the app, whose
 *  access nobody here knows.  The same holds inside a value object, a record and a list.
 *  It redacts each `mask unless` field unless the viewer passes
 *  the field's predicate (`eventPayloadMasks`).  No caller is in sight of a column, so it
 *  answers what nobody may read hidden, and the repository asks again for its own
 *  (`payloadFor`). */
export function storedEventReader(holder: LetterHolder): string {
  const events = letterEvents(holder).map((e) => ({ ...e, name: eventKey(holder.name, e.name) }));
  const shapes = JSON.stringify(shownShapes(holder));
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
  const only = `const only = (x: unknown, as: string): unknown => { if (typeof x !== "object" || x === null || as === ${JSON.stringify(WHOLE)}) return x; if (Array.isArray(x)) return x.map((i) => only(i, as)).filter((i) => i !== undefined); const shape = shapes.get(as); return shape && Object.fromEntries(shape.map(([f, s]) => [f, only((x as Record<string, unknown>)[f], s)] as const).filter(([, y]) => y !== undefined)); };`;
  return `(v) => { const o = ((typeof v === "string" ? JSON.parse(v) : v) ?? {}) as Record<string, unknown>; const shapes = new ${jsGlobal("Map")}<unknown, readonly (readonly [string, string])[]>(${shapes} as [string, [string, string][]][]); ${only} const c: Record<string, unknown> = { type: o.type, ...(only(o, String(o.type)) as object | undefined) }; ${shown} }`;
}
