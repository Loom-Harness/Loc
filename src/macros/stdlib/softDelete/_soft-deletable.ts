// What the scaffold asks about soft deletion, read off the source.

import { wordedCalls } from "../../../language/decl-header.js";
import {
  type Aggregate,
  isAggregate,
  isBoundedContext,
  type Operation,
} from "../../../language/generated/ast.js";
import { SOFT_DELETE_FLAG } from "../../../language/soft-delete-flag.js";
import { SOFT_DELETABLE } from "../../../util/soft-delete.js";

/** The aggregate of the same context `agg` extends, by its written name. */
const baseOf = (agg: Aggregate): Aggregate | undefined => {
  const ctx = agg.$container;
  if (!isBoundedContext(ctx)) return undefined;
  return ctx.members.find(
    (m): m is Aggregate => isAggregate(m) && m.name === agg.superType?.$refText,
  );
};

/** Whether `softDeletable` reaches the aggregate without this macro: written on
 *  it, on its context (`is softDeletable`, or `has softDelete`, which applies
 *  it), or on a base it extends.  Read off the written names, since macros run
 *  before linking. */
export function isSoftDeletable(agg: Aggregate, seen: ReadonlySet<Aggregate> = new Set()): boolean {
  if (seen.has(agg)) return false;
  const ctx = agg.$container;
  const written = (header: Aggregate["header"]) =>
    wordedCalls(header).some((i) => i.word === "is" && i.call.name === SOFT_DELETABLE);
  if (written(agg.header)) return true;
  if (!isBoundedContext(ctx)) return false;
  if (written(ctx.header) || wordedCalls(ctx.header).some((i) => i.call.name === "softDelete"))
    return true;
  const base = baseOf(agg);
  return base !== undefined && isSoftDeletable(base, new Set([...seen, agg]));
}

/** Whether `op` sets the flag of a soft delete to `value`.  Read off the body, not the
 *  name: the assignment is what the read filter reacts to. */
export const flagsDeleted = (op: Operation, value: boolean): boolean =>
  op.body.some(
    (s) =>
      s.$type === "AssignOrCallStmt" &&
      s.op === ":=" &&
      s.target.head === SOFT_DELETE_FLAG &&
      s.target.tail.length === 0 &&
      s.value?.$type === "BoolLit" &&
      s.value.value === String(value),
  );

/** Whether `op` brings a deleted row of `agg` back (`restore`): it addresses a row every
 *  read hides. */
export const revives = (agg: Aggregate, op: Operation): boolean =>
  flagsDeleted(op, false) && (isSoftDeletable(agg) || appliesSoftDelete(agg));

/** Whether `agg` or a base it extends writes `has softDelete`, which applies the
 *  capability where nothing else does. */
function appliesSoftDelete(agg: Aggregate, seen: ReadonlySet<Aggregate> = new Set()): boolean {
  if (seen.has(agg)) return false;
  if (wordedCalls(agg.header).some((i) => i.call.name === "softDelete")) return true;
  const base = baseOf(agg);
  return base !== undefined && appliesSoftDelete(base, new Set([...seen, agg]));
}
