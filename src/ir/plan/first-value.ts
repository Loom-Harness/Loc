// Whether the model says the first value of a field that no input carries: a field the
// server owns on an aggregate, a field of an event-sourced aggregate, a field of a
// workflow's state.  One rule for all of them, because how a record is stored does not
// change what the model means.  A projection row has a rule of its own
// (`foldRowSeeds`, D-PROJECTION-ROW-SEED).

import type { BoundedContextIR, ExprIR, FieldIR } from "../types/loom-ir.js";
import { exprUsesCurrentUser } from "../types/loom-ir.js";
import { type ExprOwner, walkReachedExprs } from "../util/reached-exprs.js";
import { walkExprDeep } from "../util/walk.js";
import type { CreateBodyEffect } from "./create-body.js";

/** What of `e` may be another value on the next load of a stream: a read of the clock or
 *  of the caller, as `e` names it.  With `ctx`, also one inside a domain service or a
 *  value object `e` uses. */
export function perLoadReads(e: ExprIR, owner: ExprOwner, ctx?: BoundedContextIR): string[] {
  const out = new Set<string>();
  walkReachedExprs(
    e,
    owner,
    (x, through) => {
      const what =
        x.kind === "literal" && x.lit === "now"
          ? "now()"
          : x.kind === "ref" && x.refKind === "current-user"
            ? "currentUser"
            : undefined;
      if (what) out.add(through ? `'${through}', which reads '${what}'` : `'${what}'`);
    },
    ctx,
  );
  return [...out];
}

/** The declared default a new record starts `f` at, where nothing sets the field at
 *  creation.  One that reads the caller is none, and in a `stream` neither is one that
 *  reads the clock or calls out of the expression, to a domain service say, which may read
 *  it: a stream folds to the same state on every load.  With `ctx`, one that reads it
 *  through a value object is found too. */
export function startDefault(
  f: Pick<FieldIR, "default">,
  stored: "row" | "stream",
  ctx?: BoundedContextIR,
): ExprIR | undefined {
  if (!f.default) return undefined;
  let perLoad = exprUsesCurrentUser(f.default);
  if (stored === "stream") {
    perLoad ||= perLoadReads(f.default, { functions: [] }, ctx).length > 0;
    walkExprDeep(f.default, (e) => {
      perLoad ||= e.kind === "call" && e.callKind !== "value-object-ctor";
    });
  }
  return perLoad ? undefined : f.default;
}

/** Why `f` has no first value the model says, given what the starting body does to it:
 *  `unset` where a path leaves it without one, `read-early` where something reads it
 *  before.  Undefined where it has a start: its default (`start`), `T?`, or a list,
 *  which starts empty.  A declared default that is no start (`startDefault`) would be
 *  dropped without a word, so there `T?` and a list owe the assignment too. */
export function firstValueGap(
  f: Pick<FieldIR, "name" | "optional" | "type" | "default">,
  effect: CreateBodyEffect,
  start: ExprIR | undefined,
): "unset" | "read-early" | undefined {
  if (start) return undefined;
  const absent = f.optional || f.type.kind === "optional" || f.type.kind === "array";
  if (absent && !f.default) return undefined;
  if (effect.readEarly.has(f.name) && effect.targets.has(f.name)) return "read-early";
  return effect.unassigned.has(f.name) ? "unset" : undefined;
}
