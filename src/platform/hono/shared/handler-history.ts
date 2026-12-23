// What a handler's body announces about its writes: the log line and counter of
// each domain operation, the audit row of each audited write, and the
// provenance lineage of each provenanced save, spelled as the derived routes
// spell them (`routes-builder.ts`) and decided by the plan
// (`ir/plan/handler-observation.ts`, `ir/plan/handler-audit.ts`).
//
// Every write is announced after the save that persists it, wherever that save
// stands (`ir/plan/after-save.ts`): a failed save leaves no line and no row
// behind, and an audit row's `after` is the saved state.  This module therefore
// spells the handler's saves too, the exit's and every block's.

import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import {
  camelId,
  DOMAIN_NAMES,
  opCreate,
  opDestroy,
  opOperation,
} from "../../../generator/_symbols/plan.js";
import type { LiveWorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import {
  auditSnapshotMembers,
  auditTenancyMembers,
} from "../../../generator/typescript/emit/audit-history.js";
import { historyTableOf } from "../../../generator/typescript/emit/history-tables.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { type AnnouncingSave, announcementPlan } from "../../../ir/plan/after-save.js";
import {
  type AuditedWrite,
  auditedHandlerWrite,
  leavesLineage,
} from "../../../ir/plan/handler-audit.js";
import type { ObservedOperation } from "../../../ir/plan/handler-observation.js";
import type { SaveEntry } from "../../../ir/plan/workflow-saves.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import { lowerFirst } from "../../../util/naming.js";

/** Where the rows go and how a repository projects an aggregate. */
export interface HistoryScope {
  /** The persistence handle the rows insert through: `tx`, never `db`, because
   *  the rows commit with the write. */
  readonly handle: string;
  /** Aggregate name → the repository variable that projects it (`toWire`). */
  readonly repoVarByAgg: ReadonlyMap<string, string>;
  /** Repository name → the variable that holds it (`repoHandles`). */
  readonly handleOf: (repoName: string) => string;
  readonly usingMikro: boolean;
}

export interface HandlerAnnouncer {
  /** `target`, saving and announcing what each statement writes. */
  wrap(target: LiveWorkflowStmtTarget): LiveWorkflowStmtTarget;
  /** The queues the rendered body fills, declared ahead of it.  Ask once the
   *  body is rendered. */
  queues(indent: string): string[];
  /** The exit saves, each followed by what it announces. */
  exitSaves(saves: readonly SaveEntry[], indent: string): string[];
}

/** Lines at an indent chosen when they are placed. */
type Lines = (indent: string) => string[];

/** The announcer of a handler body whose end saves are `saves`. */
export function handlerAnnouncer(
  ctx: Pick<BoundedContextIR, "name" | "aggregates">,
  stmts: readonly WorkflowStmtIR[],
  saves: readonly SaveEntry[],
  scope: HistoryScope,
): HandlerAnnouncer {
  const plan = announcementPlan(stmts, saves);
  const lineage = leavesLineage(stmts, ctx);
  /** What each write announces after its save, until the save is rendered. */
  const held = new Map<WorkflowStmtIR, Lines[]>();
  const queued = new Set<AnnouncingSave>();
  const queue = (s: AnnouncingSave): string => `__afterSave${s.index}`;
  let seq = 0;

  /** `lines` where the plan announces the write `st`: held for its save, or
   *  queued when the save stands outside the block `st` runs in.  `capture` is
   *  what they read from the frame the write runs in. */
  const place = (
    st: WorkflowStmtIR,
    lines: Lines,
    indent: string,
    capture: Lines = () => [],
  ): string[] => {
    const at = plan.savesOf(st);
    if (at.length === 0) return [...capture(indent), ...lines(indent)];
    const outer = at.find((s) => s.queued);
    if (outer) {
      queued.add(outer);
      return [
        ...capture(indent),
        `${indent}${queue(outer)}.push(async () => {`,
        ...lines(`${indent}  `),
        `${indent}});`,
      ];
    }
    held.set(st, [...(held.get(st) ?? []), (i) => [...capture(i), ...lines(i)]]);
    return [];
  };

  const announce = (at: AnnouncingSave | undefined, indent: string): string[] => {
    if (!at) return [];
    if (at.queued) {
      return queued.has(at)
        ? [`${indent}for (const announce of ${queue(at)}.splice(0)) await announce();`]
        : [];
    }
    return at.writes.flatMap((w) => (held.get(w) ?? []).flatMap((l) => l(indent)));
  };

  const saveLines = (e: SaveEntry, at: AnnouncingSave | undefined, indent: string): string[] => [
    `${indent}await ${scope.handleOf(e.repoName)}.save(${DOMAIN_NAMES.ts.binding(e.name)});`,
    ...announce(at, indent),
    ...(lineage(e) ? provenanceFlushLines(e, seq++, indent, scope, ctx.name) : []),
  ];

  /** `lines`, a block's rendered body, then the saves the block owes. */
  const saved = (
    lines: string[],
    list: readonly WorkflowStmtIR[] | undefined,
    owed: readonly SaveEntry[],
    indent: string,
  ): string[] => [
    ...lines,
    ...owed.flatMap((e) => saveLines(e, plan.atEnd(list ?? [], e.name), `${indent}  `)),
  ];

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
    exitSaves: (owed, indent) =>
      owed.flatMap((e) => saveLines(e, plan.atEnd(stmts, e.name), indent)),
    queues: (indent) =>
      [...queued].map((s) => `${indent}const ${queue(s)}: (() => Promise<void>)[] = [];`),
    wrap: (target) => ({
      ...target,
      saveBefore: (entries, indent) => entries.flatMap((e) => saveLines(e, plan.early(e), indent)),
      // Each block's saves are rendered into its body, so the target finds none
      // left to add.
      forEach: (st, indent, body) =>
        target.forEach(
          { ...st, savesPerIteration: [] },
          indent,
          saved(body, st.body, st.savesPerIteration, indent),
        ),
      if: (st, indent, then, other) =>
        target.if(
          { ...st, savesInElse: [], savesInThen: [] },
          indent,
          saved(then, st.thenBody, st.savesInThen, indent),
          saved(other, st.elseBody, st.savesInElse, indent),
        ),
      ifLet: (st, indent, then, other) =>
        target.ifLet(
          { ...st, savesInElse: [], savesInThen: [] },
          indent,
          saved(then, st.thenBody, st.savesInThen, indent),
          saved(other, st.elseBody, st.savesInElse, indent),
        ),
      variantMatch: (st, indent, arms, other) =>
        target.variantMatch(
          { ...st, arms: st.arms.map((a) => ({ ...a, savesInArm: [] })), savesInElse: [] },
          indent,
          st.arms.map((a, i) => saved(arms[i]!, a.body, a.savesInArm, indent)),
          saved(other, st.elseBody, st.savesInElse, indent),
        ),
      withOrg: (st, indent, body) =>
        target.withOrg(
          { ...st, savesInScope: [] },
          indent,
          saved(body, st.body, st.savesInScope, indent),
        ),
      withUser: (st, indent, body) =>
        target.withUser(
          { ...st, savesInScope: [] },
          indent,
          saved(body, st.body, st.savesInScope, indent),
        ),
      observe: (op: ObservedOperation, indent, st) => {
        const subject = `${DOMAIN_NAMES.ts.binding(op.subject)}.id as string`;
        const fields =
          op.event === "aggregateCreated"
            ? `aggregate: ${JSON.stringify(op.aggregate)}, id: ${subject}`
            : `aggregate: ${JSON.stringify(op.aggregate)}, op: ${JSON.stringify(op.op)}, id: ${subject}`;
        const line: Lines = (i) => [
          `${i}${renderHonoStoreLogCall(op.event, fields, T.requestLog)}`,
          `${i}${T.recordDomainOperation}(${JSON.stringify(op.aggregate)}, ${JSON.stringify(op.op)});`,
        ];
        return op.announce === "after" ? place(st, line, indent) : line(indent);
      },
      audit: (st, indent) => {
        const w = auditedHandlerWrite(st, ctx);
        if (!w) return undefined;
        const repo = scope.repoVarByAgg.get(w.aggregate);
        if (!repo) return undefined;
        const n = seq++;
        const subject = DOMAIN_NAMES.ts.binding(w.subject);
        const before = `__auditBefore${n}`;
        // A queued row may be one of several its save covers (one per loop
        // turn), so each keeps the state its own write left.
        const own = plan.savesOf(st).some((s) => s.queued);
        const after = own ? `__auditAfter${n}` : `${repo}.toWire(${subject})`;
        const org = own ? `__auditOrg${n}` : `${T.auditOperatingOrg}()`;
        const capture: Lines = (i) => [
          ...(own ? [`${i}const ${after} = ${repo}.toWire(${subject});`] : []),
          `${i}const __auditActor${n} = ${T.auditActor}();`,
          ...(own ? [`${i}const ${org} = ${T.auditOperatingOrg}();`] : []),
          `${i}const __auditCtx${n} = ${T.requestContext}();`,
        ];
        const row = (i: string, beforeExpr: string, afterExpr: string): string[] => [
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
              org,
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
              ...capture(indent),
              ...row(indent, before, "null"),
            ],
          };
        }
        if (w.kind === "create") {
          return {
            after: place(st, (i) => row(i, "null", after), indent, capture),
            before: [],
          };
        }
        return {
          after: place(st, (i) => row(i, before, after), indent, capture),
          before: [`${indent}const ${before} = ${repo}.toWire(${subject});`],
        };
      },
    }),
  };
}

/** The lineage a provenanced save drains into `provenance_records`, at
 *  `indent`, right after it.  `n` tells the locals of two saves in one block
 *  apart. */
function provenanceFlushLines(
  save: SaveEntry,
  n: number,
  indent: string,
  scope: HistoryScope,
  context: string,
): string[] {
  const record = DOMAIN_NAMES.ts.binding(save.name);
  const lineage = `__${lowerFirst(save.aggName)}Lineage__${n}`;
  return [
    `${indent}const ${lineage} = ${record}.drainLineage();`,
    `${indent}for (const __entry of ${lineage}) {`,
    `${indent}  const __reqCtx = ${T.requestContext}();`,
    scope.usingMikro
      ? `${indent}  await ${scope.handle}.insert(${T.provenanceRecordRowOf}.${context}.${save.aggName}, {`
      : `${indent}  await ${scope.handle}.insert(${historyTableOf("provenance", context, save.aggName, `${T.schema}`)}).values({`,
    `${indent}    traceId: ${T.randomUUID}(),`,
    `${indent}    snapshotId: __entry.snapshotId,`,
    `${indent}    targetType: __entry.target.type,`,
    `${indent}    field: __entry.target.field,`,
    `${indent}    inputs: __entry.inputs,`,
    `${indent}    computedValue: __entry.computedValue,`,
    `${indent}    at: new Date(),`,
    `${indent}    correlationId: __reqCtx?.correlationId ?? null,`,
    `${indent}    scopeId: __reqCtx?.scopeId ?? null,`,
    `${indent}    actorId: __reqCtx?.actorId ?? null,`,
    `${indent}    parentId: __reqCtx?.parentId ?? null,`,
    `${indent}  });`,
    `${indent}}`,
    `${indent}if (${lineage}.length > 0) {`,
    `${indent}  ${renderHonoStoreLogCall("provenanceRecorded", `aggregate: ${JSON.stringify(save.aggName)}, count: ${lineage}.length`, T.requestLog)}`,
    `${indent}}`,
  ];
}
