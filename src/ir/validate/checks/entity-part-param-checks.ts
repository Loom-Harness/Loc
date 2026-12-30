// -------------------------------------------------------------------------
// Entity-part-typed action parameters (#2864 D6, decision D-2 of the
// freight-audit fleet plan; mission M-T5.34).
//
// `operation replaceLines(newLines: Line[])`, where `Line` is an `entity` part
// of the same aggregate, parses and validates clean and then has no wire
// materialization on ANY backend:
//
//   node     `z.array(z.unknown())` + `body.newLines.map((e: any) => e)`
//            — compiles, but there is no wire contract, and `save()` then reads
//              `child.id` / `child.parentId` as `undefined`
//   dotnet   `List<LineResponse>` -> `ReplaceLinesCommand(List<Line>)`  CS0029
//   java     `List<LineResponse>` -> `replaceLines(List<Line>)`         javac
//   python   `list(body.newLines)` of `LineResponse` -> `list[Line]`
//
// The value-object equivalent IS emitted correctly (`z.array(LineSchema)` +
// `new Line(e.sku, e.qty)`), so the materialization step simply has no entity
// arm.  D-2 rules that it stays that way: materializing an entity part handed
// in by a client means answering a question the DSL has never answered — do
// the supplied parts REPLACE the collection (new ids, history orphaned) or
// MERGE by id?  That belongs in a proposal, not in a guess inside an emitter.
//
// SCOPE, each boundary verified against the emitters rather than assumed:
//
//   * Every action but a `private` one, which emits the domain method and no
//     request record.  An `internal` one has no route, but its command carries
//     the parameter all the same.
//   * A `create`'s input-only parameters too: its body reads them, and builds
//     the parts from a value object the same way an operation does.  A
//     parameter that sets a field follows the field, whose `<Part>Response`
//     the create input emits correctly.
//   * Entity PARTS only, matched by name against the aggregate's own parts.  A
//     `payload` / `command` / `query` also lowers to an `entity` TypeIR, and
//     #2886 emits wire types for those — they need no ruling and must not be
//     caught here.  A workflow cannot name a part at all (the scope provider
//     restricts bare-name type refs to the declaring aggregate), so workflow
//     parameters are out of scope by construction.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { inputOnlyCreateParams } from "../../plan/input-only-create.js";
import type { BoundedContextIR, OperationIR, TypeIR } from "../../types/loom-ir.js";
import { macroNameOf } from "../../types/origin.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The entity name a parameter type bottoms out in, looking through the
 *  collection / optional wrappers a part type can legally wear, plus whether
 *  that wrapper was a collection (which changes the advice wording). */
function entityTypeOf(t: TypeIR): { name: string; collection: boolean } | undefined {
  if (t.kind === "entity") return { name: t.name, collection: false };
  if (t.kind === "array") {
    const inner = entityTypeOf(t.element);
    return inner && { name: inner.name, collection: true };
  }
  if (t.kind === "optional") {
    const inner = entityTypeOf(t.inner);
    return inner && { ...inner };
  }
  return undefined;
}

export function validateEntityPartParams(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  for (const agg of ctx.aggregates) {
    const partNames = new Set(agg.parts.map((p) => p.name));
    if (partNames.size === 0) continue;
    const actions: OperationIR[] = [
      ...(agg.creates ?? []).map((c) => ({ ...c, params: inputOnlyCreateParams(agg) })),
      ...(agg.operations ?? []),
      ...(agg.destroys ?? []),
    ];
    for (const op of actions) {
      if (op.visibility === "private") continue;
      for (const param of op.params) {
        const hit = entityTypeOf(param.type);
        if (!hit || !partNames.has(hit.name)) continue;
        const written = `${param.name}: ${hit.collection ? `${hit.name}[]` : hit.name}`;
        // A macro's action has no line the author can edit, and retyping the
        // part would change the model; declaring the action replaces it.
        const macro = macroNameOf(op.origin);
        const others = op.params
          .filter((p) => !partNames.has(entityTypeOf(p.type)?.name ?? ""))
          .map((p) => `'${p.name}'`);
        diags.push({
          severity: "error",
          code: "loom.entity-part-param-unsupported",
          message:
            macro === undefined
              ? diagMessage("loom.entity-part-param-unsupported", {
                  name: agg.name,
                  opName: op.name,
                  param: written,
                  part: hit.name,
                  collection: hit.collection,
                })
              : diagMessage("loom.entity-part-param-unsupported#macro", {
                  name: agg.name,
                  opName: op.name,
                  param: written,
                  part: hit.name,
                  macro,
                  others:
                    others.length > 0 ? others.join(", ") : `none: 'operation ${op.name}() { }'`,
                }),
          source: `${ctx.name}/${agg.name}`,
          origin: macro === undefined ? agg.origin : op.origin,
        });
      }
    }
  }
}
