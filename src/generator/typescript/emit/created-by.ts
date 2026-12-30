// Who the `create` factory of an aggregate is told creates the row, for a default or a
// stamp that reads it.  The class (`aggregate.ts`), the gated create that calls it
// (`gates-builder.ts`), the write of an observer's rows and the unit tests ask here.

import {
  createInputFields,
  createOmissionValue,
  hasCreate,
  isRequiredCreateInput,
} from "../../../ir/enrich/wire-projection.js";
import { checkedStamps } from "../../../ir/plan/checked-stamps.js";
import type { AggregateIR, ExprIR } from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { createBodyStatements, createBodyUsesCurrentUser } from "../../../ir/util/op-gates.js";
import { isBareCurrentUserRef, principalSeeds } from "./audit-stamp.js";

/** The factory's parameter: `{ currentUser, actorId }` of the one who creates the row. */
export const CREATED_BY = "__by";

/** What the values the factory gives fields read of the one who creates the row: their
 *  user, their id. */
export function factoryAsks(agg: AggregateIR): { readonly user: boolean; readonly actor: boolean } {
  const asks = { user: false, actor: false };
  if (!hasCreate(agg) || agg.persistedAs === "eventLog") return asks;
  const inputs = new Set(createInputFields(agg).map((f) => f.name));
  const stamps = checkedStamps(agg) ?? [];
  const checked = new Set(stamps.map((s) => s.field));
  const hasBody = createBodyStatements(agg).length > 0;
  const read = (value: ExprIR): void => {
    if (!exprUsesCurrentUser(value)) return;
    asks[isBareCurrentUserRef(value) ? "actor" : "user"] = true;
  };
  // A field a stamp fills takes no default.
  const filled = new Set<string>();
  for (const s of principalSeeds(agg)) {
    if (!agg.fields.some((f) => f.name === s.field) || inputs.has(s.field)) continue;
    if (!hasBody && !checked.has(s.field)) continue;
    asks[s.actorId ? "actor" : "user"] = true;
    filled.add(s.field);
  }
  for (const s of stamps) {
    if (inputs.has(s.field) || filled.has(s.field)) continue;
    if (s.readsInstance) asks.user ||= exprUsesCurrentUser(s.value);
    else filled.add(s.field);
  }
  for (const f of agg.fields) {
    if (filled.has(f.name)) continue;
    if (!inputs.has(f.name)) {
      if (f.default) read(f.default);
      continue;
    }
    if (isRequiredCreateInput(f)) continue;
    const omission = createOmissionValue(f);
    if (omission.kind === "default") read(omission.expr);
  }
  return asks;
}

/** Whether the factory of `agg` takes `CREATED_BY` (`stampedBy(caller)`): a create body
 *  that reads the user has that one already. */
export function createTakesCreator(agg: AggregateIR): boolean {
  const { user, actor } = factoryAsks(agg);
  return actor || (user && !createBodyUsesCurrentUser(agg));
}
