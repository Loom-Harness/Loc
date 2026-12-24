// The node half of the domain-floor gate: `hasDomainFloorMessages` sees
// invariants, operation preconditions and orchestration preconditions; node
// also renders a named `precondition` in a canonical create body with the
// coded `DomainError` arguments, and refuses an upload that is too old as a field
// error, so the kernel class and the routes' errors[] arm must follow both.

import {
  type DomainFloorHost,
  hasDomainFloorAnswer,
  hasDomainFloorMessages,
} from "../../../generator/_i18n/domain-floor.js";
import { eventsCarryFiles } from "../../../ir/plan/file-columns.js";
import type { EnrichedBoundedContextIR } from "../../../ir/types/loom-ir.js";
import { aggregateHasFileField } from "../../../ir/util/file-field.js";
import { createBodyStatements } from "../../../ir/util/op-gates.js";
import { walkStmtsDeep } from "../../../ir/util/walk.js";

type NodeFloorHost = DomainFloorHost & Pick<EnrichedBoundedContextIR, "events" | "valueObjects">;

function createBodiesNameARule(ctx: DomainFloorHost): boolean {
  let found = false;
  for (const agg of ctx.aggregates) {
    for (const top of createBodyStatements(agg)) {
      walkStmtsDeep(top, (n) => {
        if (n.kind === "precondition" && n.message !== undefined) found = true;
      });
    }
  }
  return found;
}

/** A save that takes an upload too late names the field (`host/files.store.ts`). */
function refusesOldUploads(ctx: NodeFloorHost): boolean {
  return ctx.aggregates.some(aggregateHasFileField) || eventsCarryFiles(ctx);
}

/** `hasDomainFloorMessages` plus the create bodies and the files: gates the coded
 *  `DomainError` constructor. */
export function nodeHasDomainFloorMessages(ctx: NodeFloorHost): boolean {
  return hasDomainFloorMessages(ctx) || createBodiesNameARule(ctx) || refusesOldUploads(ctx);
}

/** `hasDomainFloorAnswer` plus the same two: gates the routes' errors[]
 *  arm. */
export function nodeHasDomainFloorAnswer(ctx: NodeFloorHost): boolean {
  return hasDomainFloorAnswer(ctx) || createBodiesNameARule(ctx) || refusesOldUploads(ctx);
}
