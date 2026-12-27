// Writes into a contained part, changed in place (`l.qty := q`, `bill.city := t`).
//
// A part is reached by reference: through the containments of `this`
// (`bill.city`), or through a local that holds one part of a list, bound by
// `lines.get(id)` or by a loop over the list.  The lowered target names the
// containments from the aggregate down either way, and carries the reference to render.

import type { LValue } from "../../language/generated/ast.js";
import { PART_GET } from "../../util/collection-ops.js";
import type { ExprIR, PathIR, TypeIR } from "../types/loom-ir.js";
import { passTargetSteps, resolveNameRef, thisDataRef } from "./lower-expr.js";
import type { Env } from "./lower-types.js";

/** The part `t` is, looking through one optional level. */
function partName(t: TypeIR | undefined): string | undefined {
  const bare = t?.kind === "optional" ? t.inner : t;
  return bare?.kind === "entity" && bare.declKind === "part" ? bare.name : undefined;
}

/** The containment `e` reads, as its path from the aggregate, or undefined for
 *  any other expression. */
function containmentPath(e: ExprIR, env: Env): readonly string[] | undefined {
  if (e.kind === "paren") return containmentPath(e.inner, env);
  if (e.kind === "ref" && e.refKind === "this-prop") return [e.name];
  if (e.kind !== "member") return undefined;
  const at = partReferencePath(e.receiver, env);
  return at && [...at, e.member];
}

/** Where the part `e` refers to is contained, when `e` is a reference to one:
 *  a single containment, `<containment>.get(id)`, or a local bound to that. */
export function partReferencePath(e: ExprIR, env: Env): readonly string[] | undefined {
  if (e.kind === "paren") return partReferencePath(e.inner, env);
  if (e.kind === "ref" && e.refKind === "let") return env.locals.get(e.name)?.partPath;
  if (e.kind === "method-call")
    return e.isCollectionOp && e.member === PART_GET ? containmentPath(e.receiver, env) : undefined;
  const type = e.kind === "ref" ? e.type : e.kind === "member" ? e.memberType : undefined;
  return partName(type) ? containmentPath(e, env) : undefined;
}

/** Where the parts a loop over `e` walks are contained, when `e` reads a
 *  containment itself: its variable refers to each part in turn. */
export function walkedPartPath(
  e: ExprIR,
  element: TypeIR,
  env: Env,
): readonly string[] | undefined {
  return partName(element) ? containmentPath(e, env) : undefined;
}

/** The target of `<lv> := …` / `+=` / `-=`. */
export function assignTarget(lv: LValue, env: Env): PathIR {
  const segments = [lv.head, ...lv.tail];
  if (!env.aggregate || lv.tail.length === 0) return { segments };
  const steps = passTargetSteps(lv);
  const part = partName(steps[segments.length - 1]);
  const memberType = steps[segments.length];
  if (!part || !memberType) return { segments };
  const own = thisDataRef(lv.head, env);
  let ref = own ?? resolveNameRef(lv.head, env, lv);
  for (let i = 1; i < segments.length - 1; i++) {
    ref = {
      kind: "member",
      receiver: ref,
      member: segments[i]!,
      receiverType: steps[i]!,
      memberType: steps[i + 1]!,
    };
  }
  const at = own ? undefined : env.locals.get(lv.head)?.partPath;
  return {
    segments: at ? [...at, ...lv.tail] : segments,
    into: { ref, part, member: lv.tail.at(-1)!, memberType },
  };
}
