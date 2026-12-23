// Whether an aggregate is change-audited: every row change of it appends one
// built-in `AuditEntry` of kind `change` naming the row.
//
// The answer is read off the observers by shape, never off a capability name,
// so `is changeAudited` and the same three observers written by hand are one
// fact.  An aggregate is change-audited when each of its create, update and
// delete join points carries an observer that appends an `AuditEntry` whose
// `kind` is `change` and whose `targetType` is the host's own name.  Its
// history is then the `change` entries of that target, read from the
// context's `audit_entries` table.

import { AUDIT_ENTRY_AGGREGATE, AUDIT_KIND } from "../../util/builtin-type-names.js";
import type { AggregateIR, ObserveEventIR } from "../types/loom-ir.js";
import { type AppendStmtIR, observerAppends } from "./observers.js";

const CHANGE_EVENTS: readonly ObserveEventIR[] = ["create", "update", "delete"];

/** The `kind` value a change entry carries. */
export const CHANGE_KIND = "change";

/** Whether `append` records a change of `agg`: an `AuditEntry` of kind
 *  `change` whose `targetType` is `agg`'s name. */
export function recordsChangeOf(agg: AggregateIR, append: AppendStmtIR): boolean {
  if (append.aggName !== AUDIT_ENTRY_AGGREGATE) return false;
  const arg = (name: string) => append.args.find((a) => a.name === name)?.value;
  const kind = arg("kind");
  const target = arg("targetType");
  return (
    kind?.kind === "ref" &&
    kind.refKind === "enum-value" &&
    kind.enumName === AUDIT_KIND &&
    kind.name === CHANGE_KIND &&
    target?.kind === "literal" &&
    target.value === agg.name
  );
}

/** Whether every create, update and delete of `agg` records a change entry. */
export function isChangeAudited(agg: AggregateIR): boolean {
  return CHANGE_EVENTS.every((event) =>
    observerAppends(agg, event).some(({ append }) => recordsChangeOf(agg, append)),
  );
}
