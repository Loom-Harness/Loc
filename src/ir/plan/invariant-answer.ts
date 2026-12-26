// What a broken aggregate `invariant` answers.
//
// An invariant is a promise the aggregate's own code keeps (D-FAILURE-MODEL).
// Who broke it decides the answer:
//
//   - the CALLER, when the row's new state is what the request carried: a
//     `create`, and an update that only copies its `patch(…)` members onto the
//     row.  That is invalid input, 422, also for a rule the request schema
//     cannot judge (a money bound, a `private` rule, one that reads a derived
//     field, `now()` or a stored value the patch left out);
//   - the MODEL, when an operation's body computed the state.  That is a bug,
//     500; a refusal the author expects is a `precondition` (422) or a `when`
//     (409).  A part is only ever built or changed by a body, so its own
//     invariants answer the same way.
//
// A value object's invariant is input validation wherever it trips (RS-9) and
// is not decided here.

import type { OperationIR } from "../types/loom-ir.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";

/** True when a broken invariant after `op` is the model's bug (500), false
 *  when it refuses the caller's input (422). */
export function invariantBreakIsDefect(op: OperationIR): boolean {
  if (op.kind === "create") return false;
  return !(isMergePatchUpdate(op) && copiesItsParams(op));
}

/** Whether the body does nothing to the row but store each parameter in the
 *  field of its name.  Its gates and preconditions do not count: they refuse
 *  before the row changes. */
function copiesItsParams(op: OperationIR): boolean {
  return op.statements.every((s) => {
    if (s.kind === "requires" || s.kind === "precondition") return true;
    return (
      s.kind === "assign" &&
      s.target.segments.length === 1 &&
      s.value.kind === "ref" &&
      s.value.refKind === "param" &&
      s.value.name === s.target.segments[0]
    );
  });
}
