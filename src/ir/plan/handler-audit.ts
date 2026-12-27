// The history rows a handler's writes owe.
//
// A derived route writes an `audit_records` row for an audited create, a named
// audited operation and an audited destroy, and drains a provenanced
// operation's lineage into `provenance_records`, all in the transaction of the
// write.  A handler performs the same writes in its body, so it owes the same
// rows, decided by the statement alone:
//
//   - `let o = Agg.create(…)` of an audited canonical create: a `create` row
//     with no `before` and the saved aggregate as `after`;
//   - `o.op(…)` of an audited operation: a row with the aggregate either side
//     of the call (the `after` is the saved state);
//   - `<Repo>.remove(o)` of an audited canonical destroy: a `destroy` row with
//     the last snapshot as `before` and no `after`, written before the delete.
//
// Every backend asks here; none re-derives which writes audit.

import type { AggregateIR, BoundedContextIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "../util/canonical-lifecycle.js";
import { commandAudited } from "../util/command-audited.js";
import { aggregateHasProvSite, createHasProvSite, opHasProvSite } from "../util/prov-id.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { announcementPlan } from "./after-save.js";
import { lookupOp } from "./operation-lookup.js";
import { FROZEN_SAVES } from "./workflow-parent-saves.js";
import type { SaveEntry } from "./workflow-saves.js";

/** One audited write a statement performs. */
export interface AuditedWrite {
  readonly kind: "create" | "operation" | "destroy";
  readonly aggregate: string;
  /** The row's `action`: `create`, the operation's name, or `destroy`. */
  readonly action: string;
  /** The local that holds the aggregate. */
  readonly subject: string;
  /** The row precedes the statement (an operation's `before` snapshot, a
   *  destroy's row) or follows the statement that builds the aggregate (a
   *  create, whose `after` is read once its save has run). */
  readonly announce: "before" | "after";
}

type Scope = Pick<BoundedContextIR, "aggregates">;

function aggregateOf(ctx: Scope, name: string): AggregateIR | undefined {
  return ctx.aggregates.find((a) => a.name === name);
}

type Write<K extends WorkflowStmtIR["kind"]> = (
  st: Extract<WorkflowStmtIR, { kind: K }>,
  ctx: Scope,
) => AuditedWrite | undefined;

const createWrite: Write<"factory-let"> = (st, ctx) => {
  const agg = aggregateOf(ctx, st.aggName);
  const create =
    agg?.persistedAs === "eventLog" ? (agg.creates?.[0] ?? null) : canonicalCreate(agg);
  return commandAudited(create)
    ? {
        action: "create",
        aggregate: st.aggName,
        announce: "after",
        kind: "create",
        subject: st.name,
      }
    : undefined;
};

const operationWrite: Write<"op-call"> = (st, ctx) => {
  const op = lookupOp(ctx, st.aggName, st.op);
  return op && commandAudited(op) && !op.extern
    ? {
        action: st.op,
        aggregate: st.aggName,
        announce: "before",
        kind: "operation",
        subject: st.target,
      }
    : undefined;
};

const destroyWrite: Write<"repo-delete"> = (st, ctx) =>
  st.entity.kind === "ref" && commandAudited(canonicalDestroy(aggregateOf(ctx, st.aggName)))
    ? {
        action: "destroy",
        aggregate: st.aggName,
        announce: "before",
        kind: "destroy",
        subject: st.entity.name,
      }
    : undefined;

/** The statements that write an aggregate, each with the audit it owes. */
const WRITES: { readonly [K in "factory-let" | "op-call" | "repo-delete"]: Write<K> } = {
  "factory-let": createWrite,
  "op-call": operationWrite,
  "repo-delete": destroyWrite,
};

/** The audited write `st` performs, or undefined when it audits none. */
export function auditedHandlerWrite(st: WorkflowStmtIR, ctx: Scope): AuditedWrite | undefined {
  if (!Object.hasOwn(WRITES, st.kind)) return undefined;
  const write = WRITES[st.kind as keyof typeof WRITES] as (
    st: WorkflowStmtIR,
    ctx: Scope,
  ) => AuditedWrite | undefined;
  return write(st, ctx);
}

/** The aggregates whose audit rows queue (`announcementPlan`): one is changed,
 *  audited, inside a loop or a branch that a save outside it covers.  Such a call
 *  runs any number of times and its `before` snapshot belongs to the block, so
 *  its row cannot be written in one place after the save. */
export function queuedAuditSubjects(
  stmts: readonly WorkflowStmtIR[],
  saves: readonly SaveEntry[],
  ctx: Scope,
): ReadonlySet<string> {
  const audited = announcementPlan(stmts, saves, FROZEN_SAVES).queues.flatMap((save) =>
    save.writes.flatMap((st) => auditedHandlerWrite(st, ctx) ?? []),
  );
  return new Set(audited.filter((w) => w.kind !== "destroy").map((w) => w.subject));
}

/** Whether any statement of `stmts`, at any depth, owes an audit row. */
export function writesAudited(stmts: readonly WorkflowStmtIR[], ctx: Scope): boolean {
  let found = false;
  for (const root of stmts) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (auditedHandlerWrite(st, ctx)) found = true;
    });
  }
  return found;
}

/** Which saves of a body flush provenance lineage: those of a local the body
 *  calls a provenanced operation on, creates with a body that writes a
 *  provenanced field, or hands to a domain service that may.  Such a write
 *  leaves lineage on its aggregate for the save to flush. */
export function leavesLineage(
  stmts: readonly WorkflowStmtIR[],
  ctx: Scope,
): (save: SaveEntry) => boolean {
  const targets = new Set<string>();
  for (const root of stmts) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind === "op-call") {
        const op = lookupOp(ctx, st.aggName, st.op);
        if (op && opHasProvSite(op)) targets.add(st.target);
      } else if (st.kind === "factory-let") {
        const agg = aggregateOf(ctx, st.aggName);
        if (agg && createHasProvSite(agg)) targets.add(st.name);
      } else if (st.kind === "domain-service-call" && st.call.kind === "call") {
        for (const a of st.call.args) if (a.kind === "ref") targets.add(a.name);
      }
    });
  }
  return (save) => {
    const agg = aggregateOf(ctx, save.aggName);
    return targets.has(save.name) && agg !== undefined && aggregateHasProvSite(agg);
  };
}
