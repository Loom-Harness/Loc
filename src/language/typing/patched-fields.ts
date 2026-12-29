// The fields a merge-patch request may leave out, asked of a handler's own
// calls: `row.update(cmd)` on a `patch(…)` operation, and `row.patch(cmd)`.
// The route takes every one of them as optional (`handlerPatchedFields`,
// `src/ir/plan/request-slot.ts`), so the handler reads them as optional too.

import type { LValue, PayloadDecl } from "../generated/ast.js";
import { isFunctionDecl, isIdType, isNameRef, isOperation } from "../generated/ast.js";
import { isPatchOperation, PATCH_STMT_NAME } from "../patch-stmt.js";
import type { Ty } from "./ty.js";

/** The bare name a call passes as its only argument: `cmd` in `row.op(cmd)`. */
export function recordPassed(lv: LValue): string | undefined {
  const [only] = lv.args;
  if (!lv.call || lv.tail.length === 0 || lv.args.length !== 1 || !only || only.name)
    return undefined;
  return isNameRef(only.value) ? only.value.name : undefined;
}

/** The required fields of `record` that `row.<method>(record)` patches; none
 *  where the call is no merge patch.  (An optional field is optional as it is.) */
export function patchedFields(row: Ty | undefined, method: string, record: PayloadDecl): string[] {
  const held = row?.kind === "optional" ? row.inner : row;
  if (record.kind !== "command" || held?.kind !== "record" || held.shape.of !== "aggregate")
    return [];
  const agg = held.shape.ref;
  const required = record.fields.filter((f) => !f.type.optional);
  const own = agg.members.find((m) => (isOperation(m) || isFunctionDecl(m)) && m.name === method);
  if (own) {
    if (!isPatchOperation(own)) return [];
    const params = new Set(own.params.map((p) => p.name));
    return required.filter((f) => params.has(f.name)).map((f) => f.name);
  }
  if (method !== PATCH_STMT_NAME) return [];
  // Every field but the row's own id names a field of the row.
  return required
    .filter((f) => {
      const { base } = f.type;
      return f.name !== "id" && !(isIdType(base) && base.target.$refText === agg.name);
    })
    .map((f) => f.name);
}
