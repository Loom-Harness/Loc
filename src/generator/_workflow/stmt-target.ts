import {
  carriedInto,
  type ObservedOperation,
  observedOperation,
  parentFirstSaves,
  type SaveEntry,
  withParentFirstSaves,
} from "../../ir/plan/index.js";
import type { ExprIR, WorkflowStmtIR } from "../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../ir/util/walk.js";
import {
  type WriteScopeContext,
  type WriteScopeGuard,
  writeScopeGuards,
} from "../../ir/util/write-scope-guards.js";

// ---------------------------------------------------------------------------
// The shared workflow statement-sequence spine — the `WorkflowStmtIR`
// analogue of the `ExprTarget` seam in `_expr/target.ts`.
//
// Every backend's workflow emitter walks the same body: the
// `WorkflowStmtIR` sequence in declaration order, recursing into `for-each`
// bodies. Only the per-kind *spelling* diverges (let syntax, block syntax,
// guard idiom, the expression renderer) plus the indent unit. Without this
// seam each backend re-implements the whole switch.
//
// Two assembly strategies share the traversal.  `sequence`
// (`renderWorkflowStmts` + a `WorkflowStmtTarget`) renders statements in order
// for the four imperative backends; `pipeline` (`lowerWorkflowPipeline` + a
// `WorkflowPipelineTarget`, below) lowers them to binding-chain steps for
// Elixir.  Each owns the dispatch + the nested-body recursion (`for-each` /
// `if-let` / `if` / `variant-match`) once; each backend supplies a leaf table.  A new
// `WorkflowStmtIR` kind is a compile error here (exhaustive switch) AND in
// every target (the interface), exactly like adding an `ExprIR.kind`.
//
// NOTE: this is the *statement* spine only. The steps after the body (exit
// saves, flushes, commit, event dispatch) belong to the plan's `workflowPostBody`,
// rendered through `post-body.ts`. The rest of the per-workflow envelope
// (route/handler shell, transaction wrapping, repo construction, param
// binding) is per-driver scaffolding and stays in each backend's emitter.
// ---------------------------------------------------------------------------

type ByKind<K extends WorkflowStmtIR["kind"]> = Extract<WorkflowStmtIR, { kind: K }>;

/** The statement kinds outside the required leaf tables: a workflow `send` and
 *  a `step` block.  The `sequence` target carries them as optional leaves,
 *  which a backend attaches to the targets of the bodies it renders steps in,
 *  and the `pipeline` target as required ones. */
type UnrenderedKind = "send" | "step";

/** The statement kinds added after the target freeze
 *  (`src/util/post-freeze-constructs.ts`).  They are left out of the
 *  frozen-era leaf tables and required only of the live targets
 *  (`LiveWorkflowStmtTarget`), so a kind added here needs no edit in a frozen
 *  backend; phase ⑦ refuses it on every frozen target, so the spine never asks
 *  a frozen table for it. */
export type PostFreezeWorkflowKind = "as-tenant" | "with-tenant";

/** The statement kinds no statement table renders: a read that stands only as
 *  the returned run of a `paged` queryHandler, whose route renders it with the
 *  page window (`pagedHandlerRead`, `src/ir/util/paged-run.ts`).  Phase ⑦
 *  admits it nowhere else (`loom.event-stream-read-placement`). */
type PagedRouteKind = "event-stream-let";

function pagedRouteOnly(st: ByKind<PagedRouteKind>): never {
  throw new Error(
    `workflow \`${st.kind}\` reached the statement spine; it is rendered only by a paged queryHandler route (loom.event-stream-read-placement)`,
  );
}

function unrendered(st: ByKind<UnrenderedKind>): never {
  throw new Error(
    `workflow \`${st.kind}\` reached a backend emitter that does not render it; its backend attaches the leaves to every body that holds a send`,
  );
}

/** A statement kind's leaf-method name: `repo-let` → `repoLet`. */
type LeafName<K extends string> = K extends `${infer Head}-${infer Rest}`
  ? `${Head}${Capitalize<LeafName<Rest>>}`
  : K;

/** One leaf method per workflow statement kind.  Both target contracts extend
 *  it, so a new kind is a required member of every backend's leaf table: the
 *  tables fail to type-check until they render it, and nothing else does
 *  (beyond the spine's own exhaustive dispatch). */
type LeafPerKind<Rendered> = {
  [K in Exclude<
    WorkflowStmtIR["kind"],
    UnrenderedKind | PostFreezeWorkflowKind | PagedRouteKind
  > as LeafName<K>]: (
    st: ByKind<K>,
    // biome-ignore lint/suspicious/noExplicitAny: each leaf declares its own trailing parameters
    ...rest: any[]
  ) => Rendered;
};

export interface WorkflowStmtTarget extends LeafPerKind<string[]> {
  /** Indent step the spine adds for a `for-each` body — `"  "` (Hono) /
   *  `"    "` (Python). The target reuses the same unit when rendering the
   *  loop's per-iteration saves. */
  readonly indentUnit: string;

  precondition(st: ByKind<"precondition">, indent: string): string[];
  requires(st: ByKind<"requires">, indent: string): string[];
  emit(st: ByKind<"emit">, indent: string): string[];
  factoryLet(st: ByKind<"factory-let">, indent: string): string[];
  repoLet(st: ByKind<"repo-let">, indent: string): string[];
  exprLet(st: ByKind<"expr-let">, indent: string): string[];
  /** `let h = Repo.history(id)` — the row's audit trail, served the way the
   *  backend's history read serves it: the read gate, the reachability probe
   *  through the entity read (404 when absent or out of scope), then the
   *  audit rows mapped to entries with the masked fields dropped. */
  historyLet(st: ByKind<"history-let">, indent: string): string[];
  /** `let xs = W.instances()` / `let x = W.instance(k)` — the workflow's
   *  instance rows, read the way the workflow's instance routes read them:
   *  its read gate, the instance wire shape, and the not-found 404 for `one`. */
  instanceLet(st: ByKind<"instance-let">, indent: string): string[];
  /** `let xs = P.all()` / `let x = P.get(k)` — a folded projection's rows
   *  through the reader its read routes call. */
  projectionLet(st: ByKind<"projection-let">, indent: string): string[];
  /** `field := value` — write `value` to the workflow's own persisted state
   *  field named by `st.target` (a single-segment `this-prop` path).  The
   *  target writes onto the backend's correlation/instance state object. */
  assign(st: ByKind<"assign">, indent: string): string[];
  repoRun(st: ByKind<"repo-run">, indent: string): string[];
  opCall(st: ByKind<"op-call">, indent: string): string[];
  /** `<Repo>.delete(o)` — a repository DELETE (destroy).  Renders to the
   *  backend's already-emitted repository delete verb.  The argument shape
   *  diverges per backend (the aggregate value for .NET/Java, `<entity>.id`
   *  for Hono/Python), so the target renders `st.entity` itself. */
  repoDelete(st: ByKind<"repo-delete">, indent: string): string[];
  resourceCall(st: ByKind<"resource-call">, indent: string): string[];
  /** `Transfer.run(src, dst, amount)` — a bare orchestrator call into a
   *  `domainService` operation (domain-services.md rev. 4, the `mutating`
   *  tier).  Renders `st.call` (a `callKind: "domain-service"` Call) as a
   *  statement; the aggregates it mutates persist via the workflow's exit-saves
   *  (`savesAtExit`), not here. */
  domainServiceCall(st: ByKind<"domain-service-call">, indent: string): string[];
  /** `notFound` — end the body with the backend's not-found answer: raise the
   *  SAME error a `getById` miss raises, carrying `notFoundStmtDetail(st)` as
   *  its message, so the route answers the identical ProblemDetails 404. */
  notFound(st: ByKind<"not-found">, indent: string): string[];

  /** `send <Record> { … }` — dispatch the record to its one handler.  Absent
   *  on a backend that does not render workflow steps. */
  send?(st: ByKind<"send">, indent: string): string[];
  /** `step <name> { … } undo { … } | final` — `render` renders a nested
   *  statement list through this same target (the spine owns the dispatch),
   *  so the target frames the block's transaction around the body it renders
   *  with its own scope state set.  Absent on a backend that does not render
   *  workflow steps. */
  step?(
    st: ByKind<"step">,
    indent: string,
    render: (stmts: readonly WorkflowStmtIR[], indent: string) => string[],
  ): string[];

  /** The body's write-scope requirement (`ir/util/write-scope-guards.ts`).
   *  When set, the spine renders `guard` for every row a statement mutates or
   *  deletes, ahead of that statement: a re-load through the aggregate's
   *  write-scope load, which raises the backend's not-found (→ 404) for a row
   *  outside the caller's write scope.  Absent on a body that cannot need
   *  one (a reactor, or a context with no narrowed write scope). */
  readonly writeScope?: {
    readonly cx: WriteScopeContext;
    guard(g: WriteScopeGuard, indent: string): string[];
  };

  /** Announces a domain operation the body performs (`observedOperation`): the
   *  lines the log and metric catalogs ask for, rendered at `indent`.  Present
   *  on a handler body, whose operations a derived route would announce; the
   *  spine places them before or after the statement as the plan says. */
  observe?(op: ObservedOperation, indent: string): string[];

  /** The audit rows the statement owes (`auditedWrite`): the lines that precede
   *  it (a snapshot, a destroy's row) and the lines that follow it (the row of
   *  a create or an operation).  Present on a handler body. */
  audit?(st: WorkflowStmtIR, indent: string): { before: string[]; after: string[] } | undefined;

  /** The saves the plan places before a statement (`parentFirstSaves`): a
   *  created aggregate a following loop or branch writes rows against.  Each
   *  entry is saved with the same statement the target uses for an end save. */
  saveBefore(entries: readonly SaveEntry[], indent: string): string[];

  /** `for-each`: `renderedBody` is the loop body already rendered at
   *  `indent + indentUnit` by the spine; the target wraps it in the backend's
   *  loop construct and appends the per-iteration saves. */
  forEach(st: ByKind<"for-each">, indent: string, renderedBody: string[]): string[];

  /** `if-let`: `renderedThen` / `renderedElse` are the two branch bodies
   *  already rendered at `indent + indentUnit` by the spine. The target runs
   *  the synthetic `findAllBy<Criterion>` retrieval with `limit: 1` — or, when
   *  `st.findMethod` is set, the repository's declared optional find — binds
   *  the row (or null/none) to `st.var`, and emits the present/absent
   *  branches — appending each branch's saves (`savesInThen` / `savesInElse`).
   *  `renderedElse` is empty when the source had no `else`. */
  ifLet(
    st: ByKind<"if-let">,
    indent: string,
    renderedThen: string[],
    renderedElse: string[],
  ): string[];

  /** `if`: `renderedThen` / `renderedElse` are the two branch bodies already
   *  rendered at `indent + indentUnit` by the spine.  The target renders
   *  `st.cond` through its expression renderer, branches on it, and appends
   *  each branch's saves (`savesInThen` / `savesInElse`).  `renderedElse` is
   *  empty when the source had no `else`. */
  if(st: ByKind<"if">, indent: string, renderedThen: string[], renderedElse: string[]): string[];

  /** `variant-match`: `renderedArms[i]` is `st.arms[i].body` and
   *  `renderedElse` the `else` body, each already rendered at
   *  `indent + indentUnit` by the spine.  The target dispatches on the
   *  subject — a presence check when `st.subjectShape === "absence"`, else a
   *  probe of the union's variant — declares each arm's `binding` at the head
   *  of its branch (a scalar variant binds its carrier's value, see
   *  `isScalarVariant`), and appends each branch's saves (`savesInArm` /
   *  `savesInElse`).  `renderedElse` is empty when the source had no `else`. */
  variantMatch(
    st: ByKind<"variant-match">,
    indent: string,
    renderedArms: string[][],
    renderedElse: string[],
  ): string[];
}

/** A live target's workflow leaves: the frozen-era contract plus one leaf per
 *  post-freeze statement kind. */
export type LiveWorkflowStmtTarget = WorkflowStmtTarget & {
  [K in PostFreezeWorkflowKind as LeafName<K>]: (
    st: ByKind<K>,
    // biome-ignore lint/suspicious/noExplicitAny: each leaf declares its own trailing parameters
    ...rest: any[]
  ) => string[];
};

/** One side of a presence `match` (`subjectShape: "absence"`): the binding
 *  the side declares (the present side's arm binding, aliasing the subject),
 *  its rendered lines, and the saves it owes at its end. */
export interface PresenceSide {
  binding?: string;
  lines: string[];
  saves: readonly { name: string; aggName: string; repoName: string }[];
}

/** Split a presence `match` into the side that runs when the subject holds a
 *  value (the `T` arm) and the side that runs when it does not (the `none`
 *  arm); the `else` body fills whichever side no arm names.  A side no arm
 *  and no `else` covers is undefined. */
export function presenceSides(
  st: ByKind<"variant-match">,
  renderedArms: string[][],
  renderedElse: string[],
): { present?: PresenceSide; absent?: PresenceSide } {
  const isAbsent = (a: (typeof st.arms)[number]) => a.varType.kind === "none" || a.isError;
  const side = (absent: boolean): PresenceSide | undefined => {
    const i = st.arms.findIndex((a) => isAbsent(a) === absent);
    const arm = st.arms[i];
    if (arm) {
      return {
        ...(!absent && arm.binding ? { binding: arm.binding } : {}),
        lines: renderedArms[i]!,
        saves: arm.savesInArm,
      };
    }
    return st.elseBody ? { lines: renderedElse, saves: st.savesInElse } : undefined;
  };
  const present = side(false);
  // An absent side with nothing to run renders no `else` at all.
  const absentSide = side(true);
  const absent =
    absentSide && (absentSide.lines.length > 0 || absentSide.saves.length > 0)
      ? absentSide
      : undefined;
  return { ...(present ? { present } : {}), ...(absent ? { absent } : {}) };
}

/** Let-bound names whose RHS was a UNION-returning find (`find x(): Agg or
 *  Err`).  Per the union-find wire contract (exception-less.md §4 /
 *  docs/payloads.md) the backends' Domain repositories lower such a find to
 *  its OPTIONAL TWIN — the success aggregate, nullable on absence — and emit
 *  NO union carrier types.  A variant-`match` over one of these bindings must
 *  therefore render as a null-check, not a carrier-pattern dispatch; backends
 *  consult this set in their `exprLet` arm. */
export function collectUnionFindLets(stmts: readonly WorkflowStmtIR[]): Set<string> {
  const out = new Set<string>();
  for (const root of stmts) {
    walkWorkflowStmtsDeep(root, (st) => {
      if (st.kind === "repo-let" && st.returnType.kind === "union") out.add(st.name);
    });
  }
  return out;
}

/** Render a workflow statement sequence at `indent`, dispatching each kind to
 *  the backend `target`. Owns the only `for-each` recursion.  Byte-identical
 *  by construction: exactly the one-level flatten of
 *  `renderWorkflowStmtChunks` (`stmts.flatMap(f)` and `stmts.map(f).flat()`
 *  are the same array for every `f`). */
export function renderWorkflowStmts(
  stmts: readonly WorkflowStmtIR[],
  target: WorkflowStmtTarget,
  indent: string,
  saves: readonly SaveEntry[] = [],
): string[] {
  return renderWorkflowStmtChunks(stmts, target, indent, saves).flat();
}

/** Same rendering as `renderWorkflowStmts`, but one chunk (the statement's
 *  own — possibly multi-line — lines array) per TOP-LEVEL `WorkflowStmtIR`
 *  instead of the pre-flattened whole.  A `for-each` / `if-let`'s nested body
 *  lines stay INSIDE their statement's chunk (`statementSubRegions` is a flat
 *  walk keyed 1:1 against `stmts`, so nested-body granularity is out of scope
 *  for this cursor — see `src/generator/_trace/sourcemap.ts`).  Lets a caller
 *  that owns the final file content recover each top-level statement's own
 *  line span for `SourceMapRecorder.fragment`, mirroring
 *  `renderTsStatementChunks` / `renderCsStatementChunks` / the Python and Java
 *  siblings — this is the `WorkflowStmtIR` analogue for workflow bodies.
 *
 *  `saves` are the list's own end saves; the plan's early saves
 *  (`parentFirstSaves`) are rendered ahead of the statement they precede, in
 *  that statement's chunk.  A caller that passes none gets no early saves at
 *  its own level; a nested body always has them, from its statement's saves. */
export function renderWorkflowStmtChunks(
  stmts: readonly WorkflowStmtIR[],
  target: WorkflowStmtTarget,
  indent: string,
  saves: readonly SaveEntry[] = [],
): string[][] {
  const { before } = parentFirstSaves(stmts, saves);
  return stmts.map((st, i) => {
    const early = before.get(i);
    const own = renderWorkflowStmt(st, target, indent);
    return early ? [...target.saveBefore(early, indent), ...own] : own;
  });
}

function renderWorkflowStmt(
  st: WorkflowStmtIR,
  target: WorkflowStmtTarget,
  indent: string,
): string[] {
  const ws = target.writeScope;
  const guards = ws ? writeScopeGuards(st, ws.cx).flatMap((g) => ws.guard(g, indent)) : [];
  const rendered = renderWorkflowStmtOwn(st, target, indent);
  const op = target.observe ? observedOperation(st) : undefined;
  const audited = target.audit?.(st, indent);
  const announced = op ? target.observe!(op, indent) : [];
  const own = [
    ...(op?.announce === "before" ? announced : []),
    ...(audited?.before ?? []),
    ...rendered,
    ...(audited?.after ?? []),
    ...(op?.announce === "before" ? [] : announced),
  ];
  return guards.length > 0 ? [...guards, ...own] : own;
}

function renderWorkflowStmtOwn(
  st: WorkflowStmtIR,
  target: WorkflowStmtTarget,
  indent: string,
): string[] {
  switch (st.kind) {
    case "precondition":
      return target.precondition(st, indent);
    case "requires":
      return target.requires(st, indent);
    case "emit":
      return target.emit(st, indent);
    case "factory-let":
      return target.factoryLet(st, indent);
    case "repo-let":
      return target.repoLet(st, indent);
    case "expr-let":
      return target.exprLet(st, indent);
    case "history-let":
      return target.historyLet(st, indent);
    case "instance-let":
      return target.instanceLet(st, indent);
    case "projection-let":
      return target.projectionLet(st, indent);
    case "assign":
      return target.assign(st, indent);
    case "repo-run":
      return target.repoRun(st, indent);
    case "op-call":
      return target.opCall(st, indent);
    case "repo-delete":
      return target.repoDelete(st, indent);
    case "for-each": {
      const body = renderWorkflowStmts(
        st.body,
        target,
        indent + target.indentUnit,
        st.savesPerIteration,
      );
      return target.forEach(withParentFirstSaves(st) as typeof st, indent, body);
    }
    case "if-let": {
      const inner = indent + target.indentUnit;
      const then = renderWorkflowStmts(st.thenBody, target, inner, st.savesInThen);
      const other = renderWorkflowStmts(st.elseBody ?? [], target, inner, st.savesInElse);
      return target.ifLet(withParentFirstSaves(st) as typeof st, indent, then, other);
    }
    case "if": {
      const inner = indent + target.indentUnit;
      const then = renderWorkflowStmts(st.thenBody, target, inner, st.savesInThen);
      const other = renderWorkflowStmts(st.elseBody ?? [], target, inner, st.savesInElse);
      return target.if(withParentFirstSaves(st) as typeof st, indent, then, other);
    }
    case "variant-match": {
      const inner = indent + target.indentUnit;
      const arms = st.arms.map((arm) =>
        renderWorkflowStmts(arm.body, target, inner, arm.savesInArm),
      );
      const other = renderWorkflowStmts(st.elseBody ?? [], target, inner, st.savesInElse);
      return target.variantMatch(withParentFirstSaves(st) as typeof st, indent, arms, other);
    }
    case "resource-call":
      return target.resourceCall(st, indent);
    case "domain-service-call":
      return target.domainServiceCall(st, indent);
    case "not-found":
      return target.notFound(st, indent);
    case "send":
      return target.send ? target.send(st, indent) : unrendered(st);
    case "step":
      return target.step
        ? target.step(st, indent, (stmts, at) => renderWorkflowStmts(stmts, target, at))
        : unrendered(st);
    case "as-tenant": {
      const live = liveLeaf(target, "asTenant", st);
      return live(st, indent, renderWorkflowStmts(st.body, target, indent + target.indentUnit));
    }
    case "with-tenant": {
      const live = liveLeaf(target, "withTenant", st);
      return live(st, indent, renderWorkflowStmts(st.body, target, indent + target.indentUnit));
    }
    case "event-stream-let":
      return pagedRouteOnly(st);
  }
}

/** A post-freeze kind's leaf on a live target.  Phase ⑦ refuses the kind on
 *  every frozen target (`loom.target-frozen-unsupported`), so a frozen table
 *  never reaches here. */
function liveLeaf<K extends PostFreezeWorkflowKind>(
  target: WorkflowStmtTarget,
  leaf: LeafName<K>,
  st: ByKind<K>,
): LiveWorkflowStmtTarget[LeafName<K>] {
  const fn = (target as Partial<LiveWorkflowStmtTarget>)[leaf];
  if (!fn) {
    throw new Error(
      `workflow \`${(st as WorkflowStmtIR).kind}\` reached a frozen backend emitter; phase ⑦ refuses it there (loom.target-frozen-unsupported)`,
    );
  }
  return fn.bind(target) as LiveWorkflowStmtTarget[LeafName<K>];
}

// ---------------------------------------------------------------------------
// The `pipeline` assembly strategy.
//
// The four imperative backends render a body as statements in sequence
// (`renderWorkflowStmts`).  A functional backend assembles it as a binding
// chain whose first failure short-circuits the rest — Elixir's `with` chain,
// or `Enum.reduce_while` for a loop body.  That backend cannot render a
// statement in isolation: whether a binding may be discarded depends on the
// statements after it, and a nested body is assembled differently from the
// top level (a loop iteration continues or halts; a branch answers its own
// result).
//
// So the pipeline spine lowers each statement to typed STEPS, not lines, and
// hands every leaf its `PipelineScope` — the statements that follow it in the
// same body, plus the expressions the caller evaluates after the body.  It
// owns the kind dispatch and the recursion into `for-each` / `if-let` / `if` /
// `variant-match` bodies; the target owns the spelling and the assembly of a
// step list into a chain.
// ---------------------------------------------------------------------------

/** One lowered statement fragment in a binding chain. */
export type PipelineStep =
  /** A fallible link: its failure short-circuits the chain.  `bindName` is the
   *  name it binds, when the chain may answer it as its result; `rebinds` are
   *  names already in scope that it binds again (a loop threading the handles
   *  its body updated back out). */
  | { kind: "clause"; text: string; bindName?: string; rebinds?: readonly string[] }
  /** An infallible binding.  Inside a chain it is a link that always matches;
   *  in a body with no fallible link it is a plain sequential binding. */
  | { kind: "let"; pattern: string; expr: string; bindName?: string }
  /** A side effect that runs only when the whole chain succeeded.  `event` marks
   *  the dispatch of an `emit`, which the plan's `emit-dispatch` step places
   *  after the body's writes; any other effect keeps its statement position. */
  | { kind: "effect"; text: string; event?: true }
  /** End the body with a failure: `clause` is the link form (it never
   *  matches); `term` is the failure the body answers when it is the body's
   *  last step. */
  | { kind: "fail"; clause: string; term: string };

/** What a statement may know about the body around it. */
export interface PipelineScope {
  /** The statements after this one in the same body. */
  readonly rest: readonly WorkflowStmtIR[];
  /** Expressions the caller evaluates after the whole body (a handler's
   *  `return`, a workflow's declared result) — reads of a binding too. */
  readonly trailing: readonly ExprIR[];
  /** True when this statement's binding is not the chain's result slot, so an
   *  unread binding may be discarded. */
  readonly discardableBind: boolean;
  /** Inside a loop body or a branch (`if` / `if let` branch, `match` arm):
   *  the names the body reads that are bound outside it (not the loop
   *  variable or the branch's own binding, not a binding of the body).  A
   *  value such a name holds must outlive the body — a mutation of it is read
   *  again by the next iteration, or by the statements after the branch — so
   *  a target that rebinds rather than mutates threads it out of the body.
   *  Empty at the top level. */
  readonly carried: ReadonlySet<string>;
}

/** A nested body: its statements, the steps the spine lowered them to, and
 *  the names they carry out of the body (`PipelineScope.carried`). */
export interface PipelineBody {
  readonly stmts: readonly WorkflowStmtIR[];
  readonly steps: PipelineStep[];
  readonly carried: ReadonlySet<string>;
}

export interface WorkflowPipelineTarget extends LeafPerKind<PipelineStep[]> {
  /** See `WorkflowStmtTarget.observe`: the steps announcing a domain operation
   *  the body performs, placed before or after the statement as the plan says. */
  observe?(op: ObservedOperation): PipelineStep[];
  /** See `WorkflowStmtTarget.audit`: the steps recording the statement's audit
   *  row, before and after it. */
  audit?(st: WorkflowStmtIR): { before: PipelineStep[]; after: PipelineStep[] } | undefined;
  precondition(st: ByKind<"precondition">, scope: PipelineScope): PipelineStep[];
  requires(st: ByKind<"requires">, scope: PipelineScope): PipelineStep[];
  emit(st: ByKind<"emit">, scope: PipelineScope): PipelineStep[];
  factoryLet(st: ByKind<"factory-let">, scope: PipelineScope): PipelineStep[];
  repoLet(st: ByKind<"repo-let">, scope: PipelineScope): PipelineStep[];
  exprLet(st: ByKind<"expr-let">, scope: PipelineScope): PipelineStep[];
  /** See `WorkflowStmtTarget.historyLet`. */
  historyLet(st: ByKind<"history-let">, scope: PipelineScope): PipelineStep[];
  /** See `WorkflowStmtTarget.instanceLet`. */
  instanceLet(st: ByKind<"instance-let">, scope: PipelineScope): PipelineStep[];
  projectionLet(st: ByKind<"projection-let">, scope: PipelineScope): PipelineStep[];
  assign(st: ByKind<"assign">, scope: PipelineScope): PipelineStep[];
  repoRun(st: ByKind<"repo-run">, scope: PipelineScope): PipelineStep[];
  opCall(st: ByKind<"op-call">, scope: PipelineScope): PipelineStep[];
  repoDelete(st: ByKind<"repo-delete">, scope: PipelineScope): PipelineStep[];
  resourceCall(st: ByKind<"resource-call">, scope: PipelineScope): PipelineStep[];
  domainServiceCall(st: ByKind<"domain-service-call">, scope: PipelineScope): PipelineStep[];
  notFound(st: ByKind<"not-found">, scope: PipelineScope): PipelineStep[];
  forEach(st: ByKind<"for-each">, scope: PipelineScope, body: PipelineBody): PipelineStep[];
  ifLet(
    st: ByKind<"if-let">,
    scope: PipelineScope,
    thenBody: PipelineBody,
    elseBody: PipelineBody,
  ): PipelineStep[];
  /** `if`: each branch is lowered with `carried` holding the names its
   *  statements read that are bound outside the `if`, so a target that
   *  rebinds rather than mutates can thread a handle a branch rebinds back
   *  out to the statements after it. */
  if(
    st: ByKind<"if">,
    scope: PipelineScope,
    thenBody: PipelineBody,
    elseBody: PipelineBody,
  ): PipelineStep[];
  variantMatch(
    st: ByKind<"variant-match">,
    scope: PipelineScope,
    arms: PipelineBody[],
    elseBody: PipelineBody,
  ): PipelineStep[];
  /** `send <Record> { … }` — dispatch the record to its one handler. */
  send(st: ByKind<"send">, scope: PipelineScope): PipelineStep[];
  /** `step <name> { … } undo { … } | final`.  A step is not a scope: a name its
   *  body binds is read by the statements after it and by its `undo` body, so
   *  `body` is lowered with those as its tail.  `undo` is the compensation body
   *  when the step has one. */
  step(
    st: ByKind<"step">,
    scope: PipelineScope,
    body: PipelineBody,
    undo: PipelineBody | undefined,
  ): PipelineStep[];
}

/** How the caller closes a top-level body. */
export interface PipelineOptions {
  /** See `PipelineScope.trailing`. */
  readonly trailing?: readonly ExprIR[];
  /** The index of the statement whose binding the chain answers as its
   *  result; every other statement's unread binding is discardable.  Omitted
   *  when the caller answers its own result. */
  readonly resultSlot?: number;
}

/** Does `st` always bind a name the chain can answer as its result?  The last
 *  such statement of a body is the result slot of a chain that answers its
 *  last binding.  A `domain-service-call` is absent on purpose: whether it
 *  binds depends on how the backend inlines it. */
function bindsResult(st: WorkflowStmtIR): boolean {
  switch (st.kind) {
    case "factory-let":
    case "repo-let":
    case "repo-run":
    case "history-let":
    case "event-stream-let":
    case "instance-let":
    case "projection-let":
    case "assign":
      return true;
    case "precondition":
    case "requires":
    case "emit":
    case "expr-let":
    case "op-call":
    case "repo-delete":
    case "resource-call":
    case "domain-service-call":
    case "not-found":
    case "for-each":
    case "if-let":
    case "if":
    case "variant-match":
    case "send":
    case "step":
    case "as-tenant":
    case "with-tenant":
      return false;
    default: {
      const _exhaustive: never = st;
      return _exhaustive;
    }
  }
}

/** The result slot of a chain that answers its last binding: the index of the
 *  last statement that always binds, or -1 when none does. */
export function lastBindingSlot(stmts: readonly WorkflowStmtIR[]): number {
  let slot = -1;
  for (let i = 0; i < stmts.length; i++) if (bindsResult(stmts[i]!)) slot = i;
  return slot;
}

/** Lower a top-level body to pipeline steps, one chunk per statement (so a
 *  caller can attribute each statement's own steps to its source).  A nested
 *  body answers its own result, so every unread binding in it is
 *  discardable. */
export function lowerWorkflowPipeline(
  stmts: readonly WorkflowStmtIR[],
  target: WorkflowPipelineTarget,
  opts: PipelineOptions = {},
): PipelineStep[][] {
  const trailing = opts.trailing ?? [];
  return stmts.map((st, i) =>
    lowerPipelineStmt(st, target, {
      rest: stmts.slice(i + 1),
      trailing,
      discardableBind: i !== opts.resultSlot,
      carried: NONE_CARRIED,
    }),
  );
}

const NONE_CARRIED: ReadonlySet<string> = new Set();

/** What follows a nested body in the body around it: a body that is not a
 *  scope (a `step`) shares its bindings with what comes after. */
interface PipelineTail {
  readonly rest: readonly WorkflowStmtIR[];
  readonly trailing: readonly ExprIR[];
}

const NO_TAIL: PipelineTail = { rest: [], trailing: [] };

function lowerPipelineBody(
  stmts: readonly WorkflowStmtIR[],
  target: WorkflowPipelineTarget,
  carried: ReadonlySet<string> = NONE_CARRIED,
  tail: PipelineTail = NO_TAIL,
): PipelineBody {
  return {
    stmts,
    carried,
    steps: stmts.flatMap((st, i) =>
      lowerPipelineStmt(st, target, {
        rest: [...stmts.slice(i + 1), ...tail.rest],
        trailing: tail.trailing,
        discardableBind: true,
        carried,
      }),
    ),
  };
}

/** The names a loop body reads that are bound outside it. */
function loopCarried(st: ByKind<"for-each">): ReadonlySet<string> {
  return carriedInto(st.body, [st.var]);
}

/** The names a branch — an `if` / `if let` branch or a `match` arm — reads
 *  that are bound outside it, plus the names the enclosing body already
 *  carries (a branch inside a loop body).  `binds` are the names the branch
 *  itself binds on entry: an `if let`'s variable, an arm's binding. */
function branchCarried(
  body: readonly WorkflowStmtIR[],
  outer: PipelineScope,
  binds: readonly string[] = [],
): ReadonlySet<string> {
  return carriedInto(body, binds, outer.carried);
}

function lowerPipelineStmt(
  st: WorkflowStmtIR,
  target: WorkflowPipelineTarget,
  scope: PipelineScope,
): PipelineStep[] {
  const own = lowerPipelineStmtOwn(st, target, scope);
  const op = target.observe ? observedOperation(st) : undefined;
  const audited = target.audit?.(st);
  if (!op && !audited) return own;
  const announced = op ? target.observe!(op) : [];
  return [
    ...(op?.announce === "before" ? announced : []),
    ...(audited?.before ?? []),
    ...own,
    ...(audited?.after ?? []),
    ...(op?.announce === "before" ? [] : announced),
  ];
}

function lowerPipelineStmtOwn(
  st: WorkflowStmtIR,
  target: WorkflowPipelineTarget,
  scope: PipelineScope,
): PipelineStep[] {
  switch (st.kind) {
    case "precondition":
      return target.precondition(st, scope);
    case "requires":
      return target.requires(st, scope);
    case "emit":
      return target.emit(st, scope);
    case "factory-let":
      return target.factoryLet(st, scope);
    case "repo-let":
      return target.repoLet(st, scope);
    case "expr-let":
      return target.exprLet(st, scope);
    case "history-let":
      return target.historyLet(st, scope);
    case "instance-let":
      return target.instanceLet(st, scope);
    case "projection-let":
      return target.projectionLet(st, scope);
    case "assign":
      return target.assign(st, scope);
    case "repo-run":
      return target.repoRun(st, scope);
    case "op-call":
      return target.opCall(st, scope);
    case "repo-delete":
      return target.repoDelete(st, scope);
    case "resource-call":
      return target.resourceCall(st, scope);
    case "domain-service-call":
      return target.domainServiceCall(st, scope);
    case "not-found":
      return target.notFound(st, scope);
    case "send":
      return target.send(st, scope);
    case "step": {
      const undo = st.compensation.kind === "undo" ? st.compensation.body : undefined;
      return target.step(
        st,
        scope,
        lowerPipelineBody(st.body, target, branchCarried(st.body, scope), {
          rest: [...(undo ?? []), ...scope.rest],
          trailing: scope.trailing,
        }),
        undo ? lowerPipelineBody(undo, target, branchCarried(undo, scope)) : undefined,
      );
    }
    case "for-each":
      return target.forEach(st, scope, lowerPipelineBody(st.body, target, loopCarried(st)));
    case "if-let":
      return target.ifLet(
        st,
        scope,
        lowerPipelineBody(st.thenBody, target, branchCarried(st.thenBody, scope, [st.var])),
        lowerPipelineBody(st.elseBody ?? [], target, branchCarried(st.elseBody ?? [], scope)),
      );
    case "if":
      return target.if(
        st,
        scope,
        lowerPipelineBody(st.thenBody, target, branchCarried(st.thenBody, scope)),
        lowerPipelineBody(st.elseBody ?? [], target, branchCarried(st.elseBody ?? [], scope)),
      );
    case "variant-match":
      return target.variantMatch(
        st,
        scope,
        st.arms.map((arm) =>
          lowerPipelineBody(
            arm.body,
            target,
            branchCarried(arm.body, scope, arm.binding ? [arm.binding] : []),
          ),
        ),
        lowerPipelineBody(st.elseBody ?? [], target, branchCarried(st.elseBody ?? [], scope)),
      );
    case "event-stream-let":
      return pagedRouteOnly(st);
    case "as-tenant":
    case "with-tenant":
      // The pipeline strategy renders only frozen targets; phase ⑦ refuses
      // post-freeze kinds there.
      throw new Error(
        "workflow `as-tenant`/`with-tenant` reached a frozen backend emitter; phase ⑦ refuses it there (loom.target-frozen-unsupported)",
      );
  }
}
