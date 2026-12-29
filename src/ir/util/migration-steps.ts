import type { MigrationStep } from "../types/migrations-ir.js";

// ---------------------------------------------------------------------------
// Transaction placement of a generation's migration steps.
//
// Every backend runner applies a generation inside a transaction, except the
// steps that must not run in one: an `addIndex` with `concurrently`
// (`CREATE INDEX CONCURRENTLY`, which Postgres refuses in a transaction), and
// a lock-safe backfill (`backfillColumn` with `outsideTransaction`), which
// would otherwise hold the ACCESS EXCLUSIVE lock of the `ADD COLUMN` before it
// for the whole UPDATE, and a foreign key that points at such an index.  Each backend emits those steps as a second
// migration unit of the same generation, applied outside a transaction and
// recorded in the runner's ledger on its own, right after the transactional
// unit.  This module is the one place that decides which steps go where, so
// the runners cannot disagree.
// ---------------------------------------------------------------------------

/** True for a step that Postgres cannot run inside a transaction block. */
function isNonTransactionalStep(step: MigrationStep): boolean {
  if (step.op === "backfillColumn" || step.op === "addForeignKey")
    return step.outsideTransaction === true;
  return step.op === "addIndex" && step.concurrently === true;
}

/** True when a generation has a non-transactional unit. */
export function hasNonTransactionalSteps(steps: readonly MigrationStep[]): boolean {
  return steps.some(isNonTransactionalStep);
}

/** A generation's steps split into its transactional unit and its
 *  non-transactional one, each in original order.  The non-transactional unit
 *  runs after the transactional one: a concurrent index can name a column the
 *  same generation adds, and the one step that depends on an index the generation
 *  creates, a foreign key to it, is marked to run in this unit behind it. */
export function splitTransactionalSteps(steps: readonly MigrationStep[]): {
  transactional: MigrationStep[];
  nonTransactional: MigrationStep[];
} {
  const transactional: MigrationStep[] = [];
  const nonTransactional: MigrationStep[] = [];
  for (const s of steps) (isNonTransactionalStep(s) ? nonTransactional : transactional).push(s);
  return { transactional, nonTransactional };
}
