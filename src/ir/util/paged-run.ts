/** The paged-run body shape — the one `paged` queryHandler body every backend
 *  emits (paged-queryHandler):
 *
 *    queryHandler H(...): <Agg> paged { let r = Repo.all(<Criterion | Retrieval>(args)); return r }
 *
 *  i.e. the returned value is a plain `let`-ref bound to a TOP-LEVEL `repo-run`
 *  statement — over a criterion (`synthCriterion`: `Repo.all(<Criterion>)`)
 *  or a named `retrieval` (`Repo.all(<Retrieval>)`,
 *  whose `sort:` becomes the page's default order) — or to the whole
 *  collection, `let r = Repo.all()`, which pages through the aggregate's own
 *  list read (the one its `GET /<aggs>` runs) and so never loads the table.  Shared by the enrich pass
 *  (which synthesises the paged FIND for this shape), the phase-⑦ refusal
 *  `loom.paged-query-handler-shape` (which rejects every other body up front)
 *  and the five `explicit-handlers` emitters, so the gate, the synthesis and
 *  the emitters can't disagree about the shape.  Lives in `ir/util/` because
 *  enrich, validate and generator consumers all read it. */

import {
  PAGING_CONTROLS,
  PAGING_WIRE,
  type PagingControl,
  pagingControl,
} from "../../util/paging-controls.js";
import { pagedReturn, pagedSortDefault } from "../stdlib/generics.js";
import {
  type BoundedContextIR,
  type CommandHandlerIR,
  type ExprIR,
  exprUsesCurrentUser,
  type ParamIR,
  type QueryHandlerIR,
  type WorkflowStmtIR,
} from "../types/loom-ir.js";
import { requestRecordFor } from "./handler-contracts.js";
import { sortableFields } from "./sortable-fields.js";

type RepoRun = Extract<WorkflowStmtIR, { kind: "repo-run" }>;
type ListRead = Extract<WorkflowStmtIR, { kind: "repo-let" }> & { op: "select-many" };

/** The statement a paged handler pages: a run of a criterion or retrieval, or
 *  the whole-collection list read `Repo.all()`. */
export type PagedRunStmt = RepoRun | ListRead;

/** The statement a paged queryHandler's `return` names, when the body has the
 *  supported shape; `undefined` otherwise. */
export function pagedRunStmt(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
): PagedRunStmt | undefined {
  const retName = h.returnValue?.kind === "ref" ? h.returnValue.name : undefined;
  if (retName === undefined) return undefined;
  return h.statements.find(
    (s): s is PagedRunStmt =>
      (s.kind === "repo-run" || (s.kind === "repo-let" && s.op === "select-many")) &&
      s.name === retName,
  );
}

/** True when the paged run is the whole collection (`Repo.all()`): it pages
 *  through the aggregate's own list read rather than a synthesized find, so
 *  each backend calls the repository method its `GET /<aggs>` calls. */
export function pagedRunReadsList(run: PagedRunStmt): run is ListRead {
  return run.kind === "repo-let";
}

/** The arguments a paged run passes before the page controls: the criterion
 *  or retrieval arguments, none for the whole collection. */
export function pagedRunArgs(run: PagedRunStmt): ExprIR[] {
  return pagedRunReadsList(run) ? [] : run.retrievalArgs;
}

/** `pagedRunStmt` for an emitter, which runs after phase ⑦ refused every other
 *  shape (`loom.paged-query-handler-shape`) — so a miss is an internal error. */
export function requirePagedRunStmt(
  h: Pick<QueryHandlerIR, "name" | "statements" | "returnValue">,
  ctxName: string,
): PagedRunStmt {
  const run = pagedRunStmt(h);
  if (!run) {
    throw new Error(
      `internal: paged queryHandler '${h.name}' in '${ctxName}' does not match the ` +
        "supported `let r = Repo.all(<Criterion | Retrieval>(args)); return r` shape. Please file a bug.",
    );
  }
  return run;
}

/** The `sort` query value a paged-run handler's route defaults to — the
 *  synthesized paged find's `pagedSortDefault` (`""` when the run is over a
 *  retrieval that declares a `sort:`, so its order is the unsorted request's;
 *  `"id"` otherwise). */
export function pagedRunSortDefault(
  h: Pick<QueryHandlerIR, "name" | "statements" | "returnValue">,
  ctx: Pick<BoundedContextIR, "repositories">,
): string {
  const run = pagedRunStmt(h);
  const find = run
    ? ctx.repositories
        .find((r) => r.aggregateName === run.aggName)
        ?.finds.find((f) => f.name === pagedRunFindName(run))
    : undefined;
  return find ? pagedSortDefault(find) : "id";
}

/** The values a paged-run handler's `sort` query parameter admits: the
 *  aggregate's sortable columns plus `""` (the run's own order), the set the
 *  aggregate's own paged list admits.  The paged find a criterion or retrieval
 *  run reads through sorts by the same columns. */
export function pagedRunSortColumns(
  h: Pick<QueryHandlerIR, "name" | "statements" | "returnValue">,
  ctx: Pick<BoundedContextIR, "aggregates">,
): readonly string[] | undefined {
  const run = pagedRunStmt(h);
  if (!run) return undefined;
  const agg = ctx.aggregates.find((a) => a.name === run.aggName);
  return agg ? [...sortableFields(agg), ""] : undefined;
}

/** The `requires` gates a paged-run handler's body opens with — rendered by
 *  every backend's paged route BEFORE the run, a 403 on failure.  A body
 *  statement is the handler's only gate surface (a handler carries no header
 *  `requires`), and `pagedHandler(requires: <Policy>)` splices exactly one. */
export function pagedRunGates(
  h: Pick<QueryHandlerIR, "statements">,
): Extract<WorkflowStmtIR, { kind: "requires" }>[] {
  return h.statements.filter(
    (s): s is Extract<WorkflowStmtIR, { kind: "requires" }> => s.kind === "requires",
  );
}

/** True when a paged-run body holds only what the paged emitters render — its
 *  `requires` gates and the run.  Anything else would be dropped silently. */
export function pagedRunBodyIsPure(h: Pick<QueryHandlerIR, "statements" | "returnValue">): boolean {
  const run = pagedRunStmt(h);
  return h.statements.every((s) => s.kind === "requires" || s === run);
}

/** True when a paged-run handler's gates read `currentUser` — the paged route
 *  must then bind the actor before the read. */
export function pagedRunGatesUseCurrentUser(h: Pick<QueryHandlerIR, "statements">): boolean {
  return pagedRunGates(h).some((g) => exprUsesCurrentUser(g.expr));
}

/** The paged FIND a paged-run handler calls — the repository method enrich
 *  synthesizes for it.  A criterion run already names it (`findAllBy<Criterion>`,
 *  shared with `Repo.all(<Criterion>)`); a retrieval run gets
 *  `page<Retrieval>`, beside the unpaged `run<Retrieval>` the retrieval itself
 *  emits; the whole collection is the repository's own `all` list read. */
export function pagedRunFindName(run: PagedRunStmt): string {
  if (pagedRunReadsList(run)) return "all";
  return run.synthCriterion ? run.retrievalName : `page${run.retrievalName}`;
}

type EventStreamRead = Extract<WorkflowStmtIR, { kind: "event-stream-let" }>;

/** The event-stream read a paged queryHandler returns —
 *
 *    queryHandler H(id: X id): XEvent paged { let e = Xs.events(id); return e }
 *
 *  — the returned `let`-ref bound to a TOP-LEVEL `events(id)` read.  The page
 *  window comes from the handler's route, like a paged run's.  `undefined`
 *  when the handler returns anything else. */
export function eventStreamReadStmt(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
): EventStreamRead | undefined {
  const retName = h.returnValue?.kind === "ref" ? h.returnValue.name : undefined;
  if (retName === undefined) return undefined;
  return h.statements.find(
    (s): s is EventStreamRead => s.kind === "event-stream-let" && s.name === retName,
  );
}

/** True when an event-stream handler's body holds only what its route renders
 *  — its `requires` gates and the read. */
export function eventStreamBodyIsPure(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
): boolean {
  const read = eventStreamReadStmt(h);
  return !!read && h.statements.every((s) => s.kind === "requires" || s === read);
}

type HistoryRead = Extract<WorkflowStmtIR, { kind: "history-let" }>;

/** The read of one row's stored records a paged queryHandler returns: its
 *  events (`Xs.events(id)`) or its audit trail (`X.history(id)`), bound at the
 *  TOP of the body and returned by name.  Both page oldest first by `page` /
 *  `pageSize` alone, and answer the getById 404 for an absent or out-of-scope
 *  row.  `undefined` when the handler returns anything else. */
export function pagedRowRead(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
): EventStreamRead | HistoryRead | undefined {
  const retName = h.returnValue?.kind === "ref" ? h.returnValue.name : undefined;
  if (retName === undefined) return undefined;
  return (
    eventStreamReadStmt(h) ??
    h.statements.find((s): s is HistoryRead => s.kind === "history-let" && s.name === retName)
  );
}

/** True when a queryHandler of `ctx` answers `aggregate`'s audit trail a page
 *  at a time. */
export function pagesHistoryOf(
  ctx: Pick<BoundedContextIR, "queryHandlers">,
  aggregate: string,
): boolean {
  return (ctx.queryHandlers ?? []).some((h) => {
    if (h.extern || !pagedReturn(h.returnType)) return false;
    const read = pagedRowRead(h);
    return read?.kind === "history-let" && read.aggName === aggregate;
  });
}

/** True when a paged row read's body holds only what its route renders — its
 *  `requires` gates and the read. */
export function pagedRowReadIsPure(h: Pick<QueryHandlerIR, "statements" | "returnValue">): boolean {
  const read = pagedRowRead(h);
  return !!read && h.statements.every((s) => s.kind === "requires" || s === read);
}

type InstanceRead = Extract<WorkflowStmtIR, { kind: "instance-let" }>;
type ProjectionRead = Extract<WorkflowStmtIR, { kind: "projection-let" }>;

/** The list read a queryHandler returns by name, bound at the TOP of its body:
 *  a workflow's instances (`W.instances()`) or a projection's rows (`P.all()`,
 *  `P(args).all()`).  Declared `paged`, the handler answers it a page at a
 *  time, in the read's own order, by `page` / `pageSize` alone. */
export function returnedListRead(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
): InstanceRead | ProjectionRead | undefined {
  const retName = h.returnValue?.kind === "ref" ? h.returnValue.name : undefined;
  if (retName === undefined) return undefined;
  return h.statements.find(
    (s): s is InstanceRead | ProjectionRead =>
      (s.kind === "instance-let" || (s.kind === "projection-let" && !s.single)) &&
      s.read.op === "all" &&
      s.name === retName,
  );
}

/** True when a returned list read's body holds only what its route renders —
 *  its `requires` gates and the read. */
export function returnedListReadIsPure(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
): boolean {
  const read = returnedListRead(h);
  return !!read && h.statements.every((s) => s.kind === "requires" || s === read);
}

/** Whether a paged handler's rows come in the order of the read itself, so its
 *  route takes `page` / `pageSize` and no `sort` / `dir`. */
export function pagesInReadOrder(h: Pick<QueryHandlerIR, "statements" | "returnValue">): boolean {
  return (pagedRowRead(h) ?? returnedListRead(h)) !== undefined;
}

/** The paging controls the route of a paged handler takes, as a model names them: all
 *  four, or `page` / `pageSize` alone for rows that come in the read's order.
 *  A field of these names in the handler's `query` record IS the control: the
 *  route parses it once and the paged read takes it. */
export function pagingControls(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
): readonly PagingControl[] {
  return pagesInReadOrder(h) ? ["page", "pageSize"] : PAGING_CONTROLS;
}

/** The workflow instance lists and projection rows a context's paged handlers
 *  read, by the name of the workflow or projection. */
export function pagedListReads(ctx: Pick<BoundedContextIR, "queryHandlers">): {
  readonly workflows: ReadonlySet<string>;
  readonly projections: ReadonlySet<string>;
} {
  const workflows = new Set<string>();
  const projections = new Set<string>();
  for (const h of ctx.queryHandlers ?? []) {
    if (h.extern || !h.returnType || !pagedReturn(h.returnType)) continue;
    const read = returnedListRead(h);
    if (read?.kind === "instance-let") workflows.add(read.workflowName);
    if (read?.kind === "projection-let") projections.add(read.projectionName);
  }
  return { workflows, projections };
}

/** True when the aggregate's rows live in one relational table, so a paged
 *  read orders and slices them in SQL. */
export function pagedListIsSingleTable(agg: {
  persistedAs?: string;
  savingShape?: string;
  extendsAggregate?: unknown;
  isAbstract: boolean;
}): boolean {
  return (
    agg.persistedAs !== "eventLog" &&
    (agg.savingShape ?? "relational") === "relational" &&
    !agg.extendsAggregate &&
    !agg.isAbstract
  );
}

/** The paging controls the request of a hand-written (`extern`) handler
 *  answering `T paged` carries beside its own fields: the body builds the page
 *  itself, so it is handed what the caller asked for.  The route parses them off
 *  the query string and defaults each one.  A name the handler or its request
 *  record declares is the author's own and is not added again.  Empty for any
 *  other handler. */
export function writtenPageControls(
  h: CommandHandlerIR | QueryHandlerIR,
  ctx: BoundedContextIR,
): readonly (ParamIR & { readonly name: PagingControl })[] {
  if (!h.extern || !h.returnType || !pagedReturn(h.returnType)) return [];
  const declared = new Set(
    h.params.flatMap((p) => (requestRecordFor(p.type, ctx)?.fields ?? [p]).map((f) => f.name)),
  );
  return PAGE_CONTROLS.filter((c) => !declared.has(c.name));
}

/** The query key of the slot `name` a routed handler declares: a hand-written
 *  page's own `sortKey` / `sortDir` rides as the control's key. */
export function writtenControlWire(
  h: CommandHandlerIR | QueryHandlerIR,
  name: string,
): string | undefined {
  const control = h.extern && h.returnType && pagedReturn(h.returnType) && pagingControl(name);
  return control ? PAGING_WIRE[control] : undefined;
}

const PAGE_CONTROLS: readonly (ParamIR & { readonly name: PagingControl })[] = [
  { name: "page", type: { kind: "primitive", name: "int" } },
  { name: "pageSize", type: { kind: "primitive", name: "int" } },
  { name: "sortKey", type: { kind: "primitive", name: "string" } },
  { name: "sortDir", type: { kind: "primitive", name: "string" } },
];
