// Whether the model says the first value of a field that no input carries: a field the
// server owns on an aggregate, a field of an event-sourced aggregate, a field of a
// workflow's state.  One rule for all of them, because how a record is stored does not
// change what the model means.  A projection row has a rule of its own
// (`foldRowSeeds`, D-PROJECTION-ROW-SEED).

import type { ExprIR, FieldIR } from "../types/loom-ir.js";
import { exprUsesCurrentUser } from "../types/loom-ir.js";
import type { CreateBodyEffect } from "./create-body.js";
import { isServerSourcedDefault } from "./server-default.js";

/** The declared default a new record starts `f` at, where nothing sets the field at
 *  creation.  One that reads the caller is none, and in a `stream` neither is one that
 *  reads the clock: a stream folds to the same state on every load. */
export function startDefault(
  f: Pick<FieldIR, "default">,
  stored: "row" | "stream",
): ExprIR | undefined {
  if (!f.default) return undefined;
  const none = stored === "stream" ? isServerSourcedDefault : exprUsesCurrentUser;
  return none(f.default) ? undefined : f.default;
}

/** Why `f` has no first value the model says, given what the starting body does to it:
 *  `unset` where a path leaves it without one, `read-early` where something reads it
 *  before.  Undefined where it has a start: its default (`start`), `T?`, or a list,
 *  which starts empty. */
export function firstValueGap(
  f: Pick<FieldIR, "name" | "optional" | "type">,
  effect: CreateBodyEffect,
  start: ExprIR | undefined,
): "unset" | "read-early" | undefined {
  if (start || f.optional || f.type.kind === "optional" || f.type.kind === "array") {
    return undefined;
  }
  if (effect.readEarly.has(f.name) && effect.targets.has(f.name)) return "read-early";
  return effect.unassigned.has(f.name) ? "unset" : undefined;
}
