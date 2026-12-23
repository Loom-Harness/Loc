// What a handler's body announces about its writes: the log line and counter of
// each domain operation, the audit row of each audited write, and the
// provenance lineage of each provenanced save, spelled as the derived routes
// spell them (`routes-builder.ts`) and decided by the plan
// (`ir/plan/handler-observation.ts`, `ir/plan/handler-audit.ts`).
//
// An aggregate the body saves at exit is announced right after that save, so a
// failed save leaves no line and no row behind and an audit row's `after` is the
// saved state; one saved anywhere else is announced where the statement runs.
// A call inside a loop or a branch queues its audit row for that save.

import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import {
  camelId,
  DOMAIN_NAMES,
  opCreate,
  opDestroy,
  opOperation,
} from "../../../generator/_symbols/plan.js";
import { afterSavePlacement } from "../../../generator/_workflow/after-save.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import {
  auditSnapshotMembers,
  auditTenancyMembers,
} from "../../../generator/typescript/emit/audit-history.js";
import { historyTableOf } from "../../../generator/typescript/emit/history-tables.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import {
  type AuditedWrite,
  auditedHandlerWrite,
  provenancedSaves,
  queuedAuditSubjects,
} from "../../../ir/plan/handler-audit.js";
import type { ObservedOperation } from "../../../ir/plan/handler-observation.js";
import type { SaveEntry } from "../../../ir/plan/workflow-saves.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";

/** Where the rows go and how a repository projects an aggregate. */
export interface HistoryScope {
  /** The persistence handle the rows insert through: `tx`, never `db`, because
   *  the rows commit with the write. */
  readonly handle: string;
  /** Aggregate name → the repository variable that projects it (`toWire`). */
  readonly repoVarByAgg: ReadonlyMap<string, string>;
  readonly usingMikro: boolean;
}

export interface HandlerAnnouncer {
  /** `target`, announcing what each statement writes. */
  wrap(target: WorkflowStmtTarget): WorkflowStmtTarget;
  /** The lines ahead of the body, at `indent`: the queue of each aggregate
   *  whose audit rows are queued. */
  head(indent: string): string[];
  /** The lines that follow the exit save of `name`, at `indent`. */
  afterSave(name: string, indent: string): string[];
}

const auditQueue = (subject: string): string =>
  `__auditAfterSave_${DOMAIN_NAMES.ts.binding(subject)}`;

/** The announcer of a handler body whose exit saves are `saves`. */
export function handlerAnnouncer(
  ctx: Pick<BoundedContextIR, "name" | "aggregates">,
  saves: readonly SaveEntry[],
  stmts: readonly WorkflowStmtIR[],
  scope: HistoryScope,
): HandlerAnnouncer {
  const { place, afterSave: placedAfterSave } = afterSavePlacement(saves);
  const queued = queuedAuditSubjects(stmts, saves, ctx);
  const afterSave = (name: string, indent: string): string[] => [
    ...placedAfterSave(name, indent),
    ...(queued.has(name)
      ? [`${indent}for (const __audit of ${auditQueue(name)}) await __audit();`]
      : []),
  ];
  /** An audit row owed after its aggregate's save: queued when the aggregate's
   *  rows are, else placed after the save. */
  const owe = (subject: string, row: (indent: string) => string[], indent: string): string[] =>
    queued.has(subject)
      ? [
          `${indent}${auditQueue(subject)}.push(async () => {`,
          ...row(`${indent}  `),
          `${indent}});`,
        ]
      : place(subject, "after", row, indent);
  let seq = 0;

  const insert = (aggregate: string, indent: string, values: string[]): string[] => [
    scope.usingMikro
      ? `${indent}await ${scope.handle}.insert(${T.auditRecordRowOf}.${ctx.name}.${aggregate}, {`
      : `${indent}await ${scope.handle}.insert(${historyTableOf("audit", ctx.name, aggregate, `${T.schema}`)}).values({`,
    ...values.map((v) => `${indent}  ${v}`),
    `${indent}});`,
  ];

  const operationId = (w: AuditedWrite): string =>
    camelId(
      w.kind === "create"
        ? opCreate(w.aggregate)
        : w.kind === "destroy"
          ? opDestroy(w.aggregate)
          : opOperation(w.aggregate, w.action),
    );

  return {
    afterSave,
    head: (indent) =>
      [...queued].map(
        (name) => `${indent}const ${auditQueue(name)}: (() => Promise<void>)[] = [];`,
      ),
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
      audit: (st, indent) => {
        const w = auditedHandlerWrite(st, ctx);
        if (!w) return undefined;
        const repo = scope.repoVarByAgg.get(w.aggregate);
        if (!repo) return undefined;
        const n = seq++;
        const subject = DOMAIN_NAMES.ts.binding(w.subject);
        const before = `__auditBefore${n}`;
        const row = (i: string, beforeExpr: string, afterExpr: string): string[] => [
          `${i}const __auditActor${n} = ${T.auditActor}();`,
          `${i}const __auditCtx${n} = ${T.requestContext}();`,
          ...insert(w.aggregate, i, [
            `auditId: ${T.randomUUID}(),`,
            `operationId: ${JSON.stringify(operationId(w))},`,
            `action: ${JSON.stringify(w.action)},`,
            `targetType: ${JSON.stringify(w.aggregate)},`,
            `targetId: ${subject}.id as string,`,
            `actor: __auditActor${n},`,
            ...auditSnapshotMembers(
              ctx.aggregates.find((a) => a.name === w.aggregate) ?? {
                name: w.aggregate,
                fields: [],
              },
              beforeExpr,
              afterExpr,
              `${T.auditSnapshots}`,
            ),
            ...auditTenancyMembers(
              ctx.aggregates.find((a) => a.name === w.aggregate),
              subject,
              `${T.auditOperatingOrg}()`,
            ),
            `at: new Date(),`,
            `status: "ok",`,
            `correlationId: __auditCtx${n}?.correlationId ?? null,`,
            `scopeId: __auditCtx${n}?.scopeId ?? null,`,
            `parentId: __auditCtx${n}?.parentId ?? null,`,
          ]),
          `${i}${renderHonoStoreLogCall("auditRecorded", `action: ${JSON.stringify(w.action)}, target: ${JSON.stringify(w.aggregate)}, actor: __auditActor${n}`, T.requestLog)}`,
        ];
        if (w.kind === "destroy") {
          return {
            after: [],
            before: [
              `${indent}const ${before} = ${repo}.toWire(${subject});`,
              ...row(indent, before, "null"),
            ],
          };
        }
        if (w.kind === "create") {
          return {
            after: owe(w.subject, (i) => row(i, "null", `${repo}.toWire(${subject})`), indent),
            before: [],
          };
        }
        return {
          after: owe(w.subject, (i) => row(i, before, `${repo}.toWire(${subject})`), indent),
          before: [`${indent}const ${before} = ${repo}.toWire(${subject});`],
        };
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

/** The exit saves of a body, each followed by what it announces: its audit
 *  rows, then its provenance lineage. */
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
