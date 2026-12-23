// What a handler's body announces about its writes: the log line and counter of
// each domain operation, the audit row of each audited write, and the
// provenance lineage of each provenanced save, decided by the plan
// (`ir/plan/handler-observation.ts`, `ir/plan/handler-audit.ts`).
//
// Every write is announced after the save that persists it, wherever that save
// stands (`ir/plan/after-save.ts`): a failed save leaves no line and no row
// behind, and an audit row's `after` is the saved state.  The rows themselves
// are the history store's (`emit/history-store.ts`).  This module therefore
// spells the handler's saves too, the exit's and every block's.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import {
  camelId,
  DOMAIN_NAMES,
  opCreate,
  opDestroy,
  opOperation,
} from "../../../generator/_symbols/plan.js";
import type { LiveWorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { historyStoreName } from "../../../generator/typescript/emit/history-store.js";
import { historyStoreModule } from "../../../generator/typescript/layout.js";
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

/** Where the rows go and how a repository projects an aggregate. */
export interface HistoryScope {
  /** The persistence handle the rows insert through: `tx`, never `db`, because
   *  the rows commit with the write. */
  readonly handle: string;
  /** Aggregate name → the repository variable that projects it (`toWire`). */
  readonly repoVarByAgg: ReadonlyMap<string, string>;
  /** Repository name → the variable that holds it (`repoHandles`). */
  readonly handleOf: (repoName: string) => string;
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
    ...(lineage(e)
      ? [`${indent}await ${history(e.aggName)}.lineage(${DOMAIN_NAMES.ts.binding(e.name)});`]
      : []),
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

  const inStore = (name: string): string => ref(tsNamed(historyStoreModule(ctx.name), name));
  /** The history of an aggregate, opened in the handler's transaction. */
  const history = (aggregate: string): string =>
    `${inStore(historyStoreName({ name: aggregate }))}(${scope.handle})`;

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
        // A queued write is recorded after the frame it ran in may have ended,
        // and may be one of several its save covers (one per loop turn): it
        // keeps its frame and the state it left.
        const own = plan.savesOf(st).some((s) => s.queued);
        const after = own ? `__auditAfter${n}` : `${repo}.toWire(${subject})`;
        const capture: Lines = (i) =>
          own
            ? [
                `${i}const ${after} = ${repo}.toWire(${subject});`,
                `${i}const __auditBy${n} = ${inStore("historyFrame")}();`,
              ]
            : [];
        const row = (i: string, beforeExpr: string, afterExpr: string): string[] => [
          `${i}await ${history(w.aggregate)}.append(${subject}, { action: ${JSON.stringify(w.action)}, operationId: ${JSON.stringify(operationId(w))}, before: ${beforeExpr}, after: ${afterExpr}${own ? `, by: __auditBy${n}` : ""} });`,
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
