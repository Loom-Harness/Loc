// The writes a `unique` key over a masked field refuses for a caller who may not read it.
//
// A duplicate is answered 409, so whoever writes a member of the key learns that another row
// holds the same values, the masked one included.  Every write that can meet the key needs
// the mask predicate as a `requires` of its own, or stands in an `if` on it: the create, and
// each operation that writes any member of it.

import { heldBy } from "../enrich/mask-flow.js";
import { admits, gateKeys } from "../enrich/mask-held.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  FieldIR,
  OperationIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import type { OriginRef } from "../types/origin.js";
import { canonicalCreate } from "../util/canonical-lifecycle.js";
import { fieldMask } from "../util/mask-of.js";
import { lifecycleGates } from "../util/op-gates.js";
import type { ClaimReading } from "../util/row-scope.js";
import { mapWorkflowBlocks } from "../util/walk.js";
import { softDeleteFlag } from "./closed-org.js";
import { heldSaves, maskedRefusals } from "./mask-refusals.js";
import { maskScope } from "./mask-scope.js";
import { uniqueKeyFields } from "./unique-key.js";

export interface UniqueOracle {
  aggregate: string;
  /** The masked member of the key. */
  field: string;
  /** What writes a member of it; absent for the create. */
  writer?: string;
  origin?: OriginRef;
}

/** The fields that decide whether a row meets the key: its members, and the flag that takes
 *  a deleted row out of the index. */
const membersOf = (agg: AggregateIR, key: NonNullable<AggregateIR["uniqueKeys"]>[number]) => {
  const flag = softDeleteFlag(agg);
  return new Set([...uniqueKeyFields(agg, key), ...(flag ? [flag] : [])]);
};

/** The masked members of the `unique` keys of `agg`, each with what decides whether a row
 *  meets a key it is in. */
function maskedMembers(agg: AggregateIR) {
  const keys = (agg.uniqueKeys ?? []).map((k) => membersOf(agg, k));
  return agg.fields.flatMap((f) => {
    const mask = fieldMask(f);
    const members = new Set(keys.flatMap((m) => (m.has(f.name) ? [...m] : [])));
    return mask && members.size > 0 ? [{ f, mask, members }] : [];
  });
}

export function uniqueOracles(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  claims: ClaimReading,
): UniqueOracle[] {
  const out = new Map<string, UniqueOracle>();
  const report = (agg: AggregateIR, f: FieldIR, writer?: string): void => {
    const found = { aggregate: agg.name, field: f.name, ...(writer ? { writer } : {}) };
    out.set(Object.values(found).join(" "), {
      ...found,
      ...(f.origin ? { origin: f.origin } : {}),
    });
  };
  for (const agg of ctx.aggregates) {
    const masked = maskedMembers(agg);
    if (masked.length === 0) continue;
    const scope = maskScope(ctx, contexts, { claims });
    const createHolds = heldBy(
      lifecycleGates(canonicalCreate(agg)).map((g) => g.expr),
      claims,
    );
    const writes = agg.operations.map((op) => ({ op, saves: heldSaves(agg, op, scope) }));
    for (const { f, mask, members } of masked) {
      if (!admits(createHolds, mask, claims)) report(agg, f);
      for (const { op, saves } of writes) {
        if (!saves.some((w) => members.has(w.field) && !admits(w.held, mask, claims))) continue;
        if (op.visibility !== "private") report(agg, f, `${agg.name}.${op.name}`);
        // The one `n.patch(cmd)` makes has no text of its own to gate: whoever calls it does.
        else if (op.patch)
          for (const writer of callersOf(ctx, agg.name, op, mask, claims)) report(agg, f, writer);
      }
    }
  }
  // A block for another principal passes that principal's gates, and answers the caller.
  if (![ctx, ...contexts].some((c) => c.aggregates.some((a) => maskedMembers(a).length > 0)))
    return [...out.values()];
  for (const { unit, aggregate, in: at, op, held } of maskedRefusals(ctx, contexts, claims)
    .forOthers) {
    // A delete takes a row out of every key.
    if (op && aggregate.destroys.includes(op)) continue;
    const saves = op && heldSaves(aggregate, op, maskScope(at, contexts, { claims }));
    for (const { f, mask, members } of maskedMembers(aggregate)) {
      if (!admits(held, mask, claims) && (!saves || saves.some((w) => members.has(w.field))))
        report(aggregate, f, unit);
    }
  }
  return [...out.values()];
}

/** The handlers and workflow starts of `ctx` that call `op` for a caller `mask` may refuse. */
function callersOf(
  ctx: BoundedContextIR,
  owner: string,
  op: OperationIR,
  mask: ExprIR,
  claims: ClaimReading,
): string[] {
  const calls = (stmts: readonly WorkflowStmtIR[]): boolean => {
    const held = new Set<string>();
    return stmts.some((s) => {
      if (s.kind === "requires") for (const k of gateKeys(s.expr, claims)) held.add(k);
      if (admits(held, mask, claims)) return false;
      let inside = false;
      // A block holds what its own gates say.
      mapWorkflowBlocks(s, (block) => {
        inside ||= calls(block);
        return block;
      });
      return inside || (s.kind === "op-call" && s.aggName === owner && s.op === op.name);
    });
  };
  return [
    ...ctx.commandHandlers.filter((h) => calls(h.statements)).map((h) => h.name),
    ...ctx.workflows.flatMap((w) =>
      w.creates
        .filter((c) => c.triggerKind === "command" && calls(c.statements))
        .map((c) => (c.name ? `${w.name}.${c.name}` : w.name)),
    ),
  ];
}
