// What a handler's body announces about its writes: the log line and counter of
// each domain operation, and the provenance lineage of each provenanced save,
// decided by the plan (`ir/plan/handler-observation.ts`,
// `ir/plan/handler-audit.ts`).  A change-audited row is recorded by the save
// itself, through its observers.
//
// Every write is announced after the save that persists it, wherever that save
// stands (`ir/plan/after-save.ts`): a failed save leaves no line and no row
// behind.  The lineage rows are the history store's
// (`emit/history-store.ts`).  This module therefore
// spells the handler's saves too, the exit's and every block's.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import type { LiveWorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { historyStoreName } from "../../../generator/typescript/emit/history-store.js";
import { historyStoreModule } from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import type { AnnouncingSave } from "../../../ir/plan/after-save.js";
import { leavesLineage } from "../../../ir/plan/handler-audit.js";
import type { ObservedOperation } from "../../../ir/plan/handler-observation.js";
import { type PlacedSave, saveSteps } from "../../../ir/plan/save-order.js";
import type { SaveEntry } from "../../../ir/plan/workflow-saves.js";
import type { BoundedContextIR, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import type { BodyActs } from "./body-acts.js";

/** Where the rows go and how a repository projects an aggregate. */
export interface HistoryScope {
  /** The persistence handle the rows insert through: `tx`, never `db`, because
   *  the rows commit with the write. */
  readonly handle: string;
  /** Repository name → the variable that holds it (`repoHandles`). */
  readonly handleOf: (repoName: string) => string;
  /** What each save persists, and the row it takes. */
  readonly acts: BodyActs;
}

export interface HandlerAnnouncer {
  /** `target`, saving and announcing what each statement writes. */
  wrap(target: LiveWorkflowStmtTarget): LiveWorkflowStmtTarget;
  /** What the rendered body fills and uses, declared ahead of it.  Ask once the
   *  body is rendered. */
  queues(indent: string): string[];
  /** The exit saves, each followed by what it announces. */
  exitSaves(saves: readonly SaveEntry[], indent: string): string[];
}

/** Lines at an indent chosen when they are placed. */
type Lines = (indent: string) => string[];

/** The announcer of a handler body. */
export function handlerAnnouncer(
  ctx: Pick<BoundedContextIR, "name" | "aggregates">,
  stmts: readonly WorkflowStmtIR[],
  scope: HistoryScope,
): HandlerAnnouncer {
  const { acts } = scope;
  const { plan } = acts;
  const lineage = leavesLineage(stmts, ctx);
  /** What each write announces after its save, until the save is rendered. */
  const held = new Map<WorkflowStmtIR, Lines[]>();
  const queued = new Set<AnnouncingSave>();
  const queue = (s: AnnouncingSave): string => `__afterSave${s.index}`;

  /** `lines` where the plan announces the write `st`: held for its save, or
   *  queued when the save stands outside the block `st` runs in. */
  const place = (st: WorkflowStmtIR, lines: Lines, indent: string): string[] => {
    const at = plan.savesOf(st);
    if (at.length === 0) return lines(indent);
    const outer = at.find((s) => s.queued);
    if (outer) {
      queued.add(outer);
      return [
        `${indent}${queue(outer)}.push(async () => {`,
        ...lines(`${indent}  `),
        `${indent}});`,
      ];
    }
    held.set(st, [...(held.get(st) ?? []), lines]);
    return [];
  };

  const announce = (at: AnnouncingSave, indent: string): string[] => {
    if (at.queued) {
      return queued.has(at)
        ? [`${indent}for (const announce of ${queue(at)}.splice(0)) await announce();`]
        : [];
    }
    return at.writes.flatMap((w) => (held.get(w) ?? []).flatMap((l) => l(indent)));
  };

  /** The saves one point of the body owes (`saveSteps`), each announced once it is
   *  stored.  `siteOf` says what a save persists. */
  const savesLines = (
    owed: readonly SaveEntry[],
    siteOf: (e: SaveEntry) => AnnouncingSave | undefined,
    indent: string,
  ): string[] => {
    const placed = owed.flatMap((save): PlacedSave[] => {
      const at = siteOf(save);
      if (at !== undefined) return [{ save, at }];
      // A service is handed read-only rows here, so it changed nothing.
      if (plan.handedOnly(save)) return [];
      throw new Error(`internal: a body saves '${save.name}', which no statement wrote`);
    });
    return saveSteps(placed, ctx.aggregates).flatMap((step) =>
      step.kind === "one"
        ? [...acts.save(step.one.save, step.one.at, indent), ...afterSave(step.one, indent)]
        : [
            ...acts.saveAll(step.saves, indent),
            ...step.saves.flatMap((one) => afterSave(one, indent)),
          ],
    );
  };

  const afterSave = ({ save, at }: PlacedSave, indent: string): string[] => [
    ...announce(at, indent),
    ...(lineage(save)
      ? [`${indent}await ${history(save.aggName)}.lineage(${DOMAIN_NAMES.ts.binding(save.name)});`]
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
    ...savesLines(owed, (e) => plan.atEnd(list ?? [], e.name), `${indent}  `),
  ];

  /** The history of an aggregate, opened in the handler's transaction. */
  const history = (aggregate: string): string =>
    `${ref(tsNamed(historyStoreModule(ctx.name), historyStoreName({ name: aggregate })))}(${scope.handle})`;

  return {
    exitSaves: (owed, indent) => savesLines(owed, (e) => plan.atEnd(stmts, e.name), indent),
    queues: (indent) => [
      ...acts.ownWork(indent),
      ...acts.declarations(indent),
      ...[...queued].map((s) => `${indent}const ${queue(s)}: (() => Promise<void>)[] = [];`),
    ],
    wrap: (target) => ({
      ...target,
      saveBefore: (entries, indent) => savesLines(entries, plan.early, indent),
      // Each block's saves are rendered into its body.
      forEach: (st, indent, body) =>
        target.forEach(st, indent, saved(body, st.body, st.savesPerIteration, indent)),
      if: (st, indent, then, other) =>
        target.if(
          st,
          indent,
          saved(then, st.thenBody, st.savesInThen, indent),
          saved(other, st.elseBody, st.savesInElse, indent),
        ),
      ifLet: (st, indent, then, other) =>
        target.ifLet(
          st,
          indent,
          saved(then, st.thenBody, st.savesInThen, indent),
          saved(other, st.elseBody, st.savesInElse, indent),
        ),
      variantMatch: (st, indent, arms, other) =>
        target.variantMatch(
          st,
          indent,
          st.arms.map((a, i) => saved(arms[i]!, a.body, a.savesInArm, indent)),
          saved(other, st.elseBody, st.savesInElse, indent),
        ),
      withTenant: (st, indent, body) =>
        target.withTenant(st, indent, saved(body, st.body, st.savesInScope, indent)),
      withUser: (st, indent, body) =>
        target.withUser(st, indent, saved(body, st.body, st.savesInScope, indent)),
      observe: (op: ObservedOperation, indent, st) => {
        // The gated function announces the operation itself, once it is allowed.
        if (op.event !== "aggregateCreated") return [];
        const subject = `${DOMAIN_NAMES.ts.binding(op.subject)}.id as string`;
        const fields = `aggregate: ${JSON.stringify(op.aggregate)}, id: ${subject}`;
        const line: Lines = (i) => [
          `${i}${renderHonoStoreLogCall(op.event, fields, T.requestLog)}`,
          `${i}${T.recordDomainOperation}(${JSON.stringify(op.aggregate)}, ${JSON.stringify(op.op)});`,
        ];
        return op.announce === "after" ? place(st, line, indent) : line(indent);
      },
    }),
  };
}
