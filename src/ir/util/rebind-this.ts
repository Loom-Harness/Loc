// A gate of an aggregate read off a row another body holds (`can o.ship()`).

import type { ExprIR, TypeIR } from "../types/loom-ir.js";
import { mapExprChildren } from "./walk.js";

/** `e` with its `this` rebound to `receiver`: `this` → the receiver, a bare
 *  field → `receiver.field`, the bare `id` → `receiver.id`, and a bare call
 *  of the aggregate's own function → that function called on the receiver. */
export function rebindThis(
  e: ExprIR,
  receiver: ExprIR,
  receiverType: TypeIR,
  /** The receiver aggregate's derived members, lowered in its own scope. */
  derived: ReadonlyMap<string, ExprIR> = new Map(),
): ExprIR {
  if (e.kind === "this") return receiver;
  if (e.kind === "id") {
    return {
      kind: "member",
      receiver,
      member: "id",
      receiverType,
      memberType: {
        kind: "id",
        targetName: receiverType.kind === "entity" ? receiverType.name : "",
        ...(receiverType.kind === "entity" && receiverType.context
          ? { context: receiverType.context }
          : {}),
      },
    };
  }
  // A derived member is its body, read off the receiver: an inlined gate
  // reads only the receiver's fields, which every target renders.
  if (e.kind === "ref" && e.refKind === "this-derived") {
    const body = derived.get(e.name);
    if (body) return { kind: "paren", inner: rebindThis(body, receiver, receiverType, derived) };
  }
  if (e.kind === "ref" && e.refKind === "this-prop") {
    return {
      kind: "member",
      receiver,
      member: e.name,
      receiverType,
      memberType: e.type ?? { kind: "primitive", name: "string" },
    };
  }
  if (e.kind === "call" && e.callKind === "function") {
    return {
      kind: "method-call",
      receiver,
      member: e.name,
      args: e.args.map((a) => rebindThis(a, receiver, receiverType, derived)),
      receiverType,
      isCollectionOp: false,
      ...(e.resultType ? { resultType: e.resultType } : {}),
    };
  }
  return mapExprChildren(e, (c) => rebindThis(c, receiver, receiverType, derived));
}
