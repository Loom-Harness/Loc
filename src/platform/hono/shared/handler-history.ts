// What a handler's body announces about its writes: the log line and counter of
// each domain operation, and the provenance lineage of each provenanced save, spelled as the derived routes
// spell them (`routes-builder.ts`) and decided by the plan
// (`ir/plan/handler-observation.ts`, `ir/plan/handler-audit.ts`).
//
// An aggregate the body saves at exit is announced right after that save, so a
// failed save leaves no line and no row behind; one saved anywhere else is announced where the statement runs.

import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { afterSavePlacement } from "../../../generator/_workflow/after-save.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { historyTableOf } from "../../../generator/typescript/emit/history-tables.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { provenancedSaves } from "../../../ir/plan/handler-audit.js";
import type { ObservedOperation } from "../../../ir/plan/handler-observation.js";
import type { SaveEntry } from "../../../ir/plan/workflow-saves.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";

/** Where the lineage rows go. */
export interface HistoryScope {
  /** The persistence handle the rows insert through: `tx`, never `db`, because
   *  the rows commit with the write. */
  readonly handle: string;
  readonly usingMikro: boolean;
}

export interface HandlerAnnouncer {
  /** `target`, announcing what each statement writes. */
  wrap(target: WorkflowStmtTarget): WorkflowStmtTarget;
  /** The lines that follow the exit save of `name`, at `indent`. */
  afterSave(name: string, indent: string): string[];
}

/** The announcer of a handler body whose exit saves are `saves`. */
export function handlerAnnouncer(saves: readonly SaveEntry[]): HandlerAnnouncer {
  const { place, afterSave } = afterSavePlacement(saves);

  return {
    afterSave,
    wrap: (target) => ({
      ...target,
      // A save the plan moves ahead of a loop (parents first) takes the
      // audit rows that would have followed it at the exit.
      saveBefore: (entries, indent) => [
        ...target.saveBefore(entries, indent),
        ...entries.flatMap((e) => afterSave(e.name, indent)),
      ],
      observe: (op: ObservedOperation, indent) => {
        const subject = `${DOMAIN_NAMES.ts.binding(op.subject)}.id as string`;
        const fields =
          op.event === "aggregateCreated"
            ? `aggregate: ${JSON.stringify(op.aggregate)}, id: ${subject}`
            : `aggregate: ${JSON.stringify(op.aggregate)}, op: ${JSON.stringify(op.op)}, id: ${subject}`;
        return place(
          op.subject,
          op.announce,
          (i) => [
            `${i}${renderHonoStoreLogCall(op.event, fields, T.requestLog)}`,
            `${i}${T.recordDomainOperation}(${JSON.stringify(op.aggregate)}, ${JSON.stringify(op.op)});`,
          ],
          indent,
        );
      },
    }),
  };
}

/** The lineage a provenanced exit save drains into `provenance_records`, at
 *  `indent`, right after its save. */
function provenanceFlushLines(
  save: SaveEntry,
  indent: string,
  scope: HistoryScope,
  context: string,
): string[] {
  const v = DOMAIN_NAMES.ts.binding(save.name);
  return [
    `${indent}const __prov_${v} = ${v}.drainProv();`,
    `${indent}const __provCtx_${v} = ${T.requestContext}();`,
    `${indent}for (const t of __prov_${v}) {`,
    scope.usingMikro
      ? `${indent}  await ${scope.handle}.insert(${T.provenanceRecordRowOf}.${context}.${save.aggName}, {`
      : `${indent}  await ${scope.handle}.insert(${historyTableOf("provenance", context, save.aggName, `${T.schema}`)}).values({`,
    `${indent}    traceId: ${T.randomUUID}(),`,
    `${indent}    snapshotId: t.snapshotId,`,
    `${indent}    targetType: t.target.type,`,
    `${indent}    field: t.target.field,`,
    `${indent}    inputs: t.inputs,`,
    `${indent}    computedValue: t.computedValue,`,
    `${indent}    at: new Date(),`,
    `${indent}    correlationId: __provCtx_${v}?.correlationId ?? null,`,
    `${indent}    scopeId: __provCtx_${v}?.scopeId ?? null,`,
    `${indent}    actorId: __provCtx_${v}?.actorId ?? null,`,
    `${indent}    parentId: __provCtx_${v}?.parentId ?? null,`,
    `${indent}  });`,
    `${indent}}`,
    `${indent}if (__prov_${v}.length > 0) {`,
    `${indent}  ${renderHonoStoreLogCall("provenanceRecorded", `aggregate: ${JSON.stringify(save.aggName)}, count: __prov_${v}.length`, T.requestLog)}`,
    `${indent}}`,
  ];
}

/** The exit saves of a body, each followed by what it announces and its
 *  provenance lineage. */
export function exitSaveLines(
  saves: readonly SaveEntry[],
  stmts: readonly WorkflowStmtIR[],
  indent: string,
  announcer: HandlerAnnouncer,
  scope: HistoryScope,
  ctx: Pick<BoundedContextIR, "name" | "aggregates">,
  save: (s: SaveEntry) => string,
): string[] {
  const flushed = new Set(provenancedSaves(saves, stmts, ctx).map((s) => s.name));
  return saves.flatMap((s) => [
    `${indent}${save(s)}`,
    ...announcer.afterSave(s.name, indent),
    ...(flushed.has(s.name) ? provenanceFlushLines(s, indent, scope, ctx.name) : []),
  ]);
}
