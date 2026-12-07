import { namesBound, namesUsed, refsRead } from "../../ir/plan/index.js";
import { type WorkflowStep, workflowSteps } from "../../ir/plan/workflow-steps.js";
import type { ExprIR, FieldIR, WorkflowIR, WorkflowStmtIR } from "../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../ir/util/walk.js";
import { lines } from "../../util/code-builder.js";
import { snake } from "../../util/naming.js";
import { PY_IMPORTS, pyRef } from "../_imports/python.js";
import { LogEvents } from "../_obs/log-events.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import type { WorkflowStmtTarget } from "../_workflow/stmt-target.js";
import { PY_FILES, PYM } from "./layout.js";
import { PY } from "./py-symbols.js";

// ---------------------------------------------------------------------------
// Workflow `send` and `step` -> FastAPI + SQLAlchemy.
//
// Every decision comes from the plan (`workflowSteps`: a step's mode and
// compensation; `sendPrincipal`: whose `current_user` the dispatch is given):
//
//   own-commit  the unit runs on a session no transaction of this body holds
//               (`own_step`).  A lone send is the context bus's `send` on a
//               session of its own, committed when the handler returns.  A
//               `step` block opens ONE such session at `{` and commits it at
//               `}`; every sent handler inside runs on it, so a handler's own
//               commit only stages and the block's events go out after the
//               block has committed.  A failure rolls the whole block back.
//   joins       the send / block dispatches on the session the enclosing scope
//               runs on (`joined_step`): nothing commits here.  A sent
//               handler that answers an expected failure rolls back to a
//               savepoint it took on entry, so it undoes its own work only.
//
// `undo { … }` is a closure pushed on the body's undo list once its own-commit
// step has committed; the body runs the list newest first when something
// after it fails, each in a session and transaction of its own.
// ---------------------------------------------------------------------------

/** The generated helper module the frames live in. */
export const STEPS_MODULE = PYM.dbSteps;
export const STEPS_PATH = PY_FILES.dbSteps;

const S = {
  own_step: pyRef(STEPS_MODULE, "own_step"),
  own_transaction: pyRef(STEPS_MODULE, "own_transaction"),
  joined_step: pyRef(STEPS_MODULE, "joined_step"),
  run_undos: pyRef(STEPS_MODULE, "run_undos"),
  open_savepoint: pyRef(STEPS_MODULE, "open_savepoint"),
  Undo: pyRef(STEPS_MODULE, "Undo"),
} as const;

/** The body's list of undo closures. */
const UNDO_LIST = "__undos";

/** The record a send constructs and the bus that runs its handler. */
export interface SentRecordPy {
  /** The module and name of the request record's class. */
  readonly recordModule: string;
  readonly recordName: string;
  /** The context's bus module (`send`) and the name a caller binds it under. */
  readonly busModule: string;
  readonly busAlias: string;
  /** The handler reads the caller (`current_user`). */
  readonly usesUser: boolean;
  /** The record's declared fields, in declaration order. */
  readonly fields: readonly FieldIR[];
}

/** Resolves `<context>.<record>` to the request the record's handler takes;
 *  undefined when the record has no request record (a workflow `create`, or a
 *  `paged` handler). */
export type SentRecordResolver = (context: string, record: string) => SentRecordPy | undefined;

/** How the body names the bus and the records it sends: a module-level import
 *  (`ref` markers) or a function-local import, for a body that lives in a
 *  module the handlers import in turn (`app/host/dispatch.py`). */
export type SentSpelling = "module" | "local";

export interface PyStepRendering {
  readonly workflow: string;
  /** The step plan of the body being rendered, by statement. */
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  readonly records: SentRecordResolver;
  readonly spelling: SentSpelling;
  /** The session the body itself runs on. */
  readonly bodySession: string;
  /** The steps whose undo closure may outlive a loop iteration. */
  readonly inLoop: ReadonlySet<WorkflowStmtIR>;
}

/** The bodies of a workflow that run statements: the command `create`, the
 *  event-started `create`s and the `on` reactors. */
export function workflowBodies(wf: WorkflowIR): (readonly WorkflowStmtIR[])[] {
  return [
    wf.statements,
    ...(wf.creates ?? []).map((c) => c.statements),
    ...(wf.subscriptions ?? []).map((o) => o.statements),
  ];
}

/** True when some workflow of `contexts` holds a workflow `send` or a `step`
 *  block (`anyStep`: a `step` block only). */
export function contextsHoldSteps(
  contexts: readonly { readonly workflows: readonly WorkflowIR[] }[],
  anyStep = false,
): boolean {
  let found = false;
  for (const ctx of contexts)
    for (const wf of ctx.workflows)
      for (const body of workflowBodies(wf))
        for (const st of body)
          walkWorkflowStmtsDeep(st, (n) => {
            if (n.kind === "step" || (!anyStep && n.kind === "send")) found = true;
          });
  return found;
}

/** True when a body holds a workflow `send` or a `step` block. */
export function hasSendOrStep(statements: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send" || n.kind === "step") found = true;
    });
  return found;
}

/** The sends of a body, in source order. */
function sendsOf(statements: readonly WorkflowStmtIR[]) {
  const out: Extract<WorkflowStmtIR, { kind: "send" }>[] = [];
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send") out.push(n);
    });
  return out;
}

/** True when a body sends a record whose handler reads the caller. */
export function sendsNeedUser(
  statements: readonly WorkflowStmtIR[],
  records: SentRecordResolver,
): boolean {
  return sendsOf(statements).some((s) => records(s.context, s.record)?.usesUser);
}

/** The step plan of one body, and what its rendering needs. */
export interface BodySteps {
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  /** Some committed step carries `undo { … }`. */
  readonly hasUndo: boolean;
  readonly inLoop: ReadonlySet<WorkflowStmtIR>;
  /** The records its sends dispatch. */
  readonly sent: readonly { readonly context: string; readonly record: string }[];
}

/** The plan of `statements`; undefined when the body holds no send or step.
 *  `holdsTransaction` is the body's own transaction (every step then joins it). */
export function bodySteps(
  wf: WorkflowIR,
  statements: readonly WorkflowStmtIR[],
  holdsTransaction: boolean,
): BodySteps | undefined {
  if (!hasSendOrStep(statements)) return undefined;
  const steps = workflowSteps(statements, holdsTransaction, wf.stateFields.length > 0);
  const inLoop = new Set<WorkflowStmtIR>();
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind !== "for-each") return;
      for (const b of n.body)
        walkWorkflowStmtsDeep(b, (m) => {
          if (m.kind === "step") inLoop.add(m);
        });
    });
  return {
    plan: new Map(steps.map((s) => [s.stmt, s])),
    hasUndo: steps.some((s) => s.mode === "own-commit" && s.compensation === "undo"),
    inLoop,
    sent: sendsOf(statements).map((s) => ({ context: s.context, record: s.record })),
  };
}

/** The function-local imports a body that spells its sends `local` opens with:
 *  each sent record's class and bus, in a stable order. */
export function localSendImports(
  steps: readonly BodySteps[],
  records: SentRecordResolver,
  indent: string,
): string[] {
  const out = new Set<string>();
  for (const s of steps)
    for (const { context, record } of s.sent) {
      const sent = records(context, record);
      if (!sent) continue;
      out.add(
        `${indent}from ${sent.recordModule} import ${sent.recordName} as ${localRecordAlias(sent)}`,
      );
      out.add(`${indent}from ${sent.busModule} import send as ${sent.busAlias}`);
    }
  return [...out].sort();
}

const localRecordAlias = (sent: SentRecordPy): string => `_${sent.recordName}`;

/** `app/platform/db/steps.py`: the session frames of a step, its log lines, the savepoint
 *  of a joined handler and the undo runner. */
export function renderPyWorkflowSteps(): string {
  const log = (event: keyof typeof LogEvents, fields: string): string =>
    `${PY.log}("${LogEvents[event].level}", "${LogEvents[event].event}", ${fields})`;
  return lines(
    `"""Session frames of workflow steps.  Auto-generated.`,
    "",
    "A step that commits on its own runs on a session and a transaction of its own;",
    "the events its handlers raise go out once that transaction has committed.  A",
    "step that joins runs on the session of the scope around it.",
    `"""`,
    "",
    PY_IMPORTS,
    "",
    "# The innermost named step a failure happened in; the problem answer names it.",
    `failed_step: ${pyRef("contextvars", "ContextVar")}[str | None] = ${pyRef("contextvars", "ContextVar")}(`,
    `    "workflow_failed_step", default=None`,
    ")",
    "",
    "# The undo of a committed step: its name and the closure that undoes it.",
    `Undo = tuple[str, ${pyRef("collections.abc", "Callable")}[[], ${pyRef("collections.abc", "Awaitable")}[None]]]`,
    "",
    "",
    "def _failed(workflow: str, step: str, err: BaseException, named: bool) -> None:",
    `    ${log("stepFailed", "workflow=workflow, step=step, error=str(err)")}`,
    "    if named and failed_step.get() is None:",
    "        failed_step.set(step)",
    "",
    "",
    `@${pyRef("contextlib", "asynccontextmanager")}`,
    `async def own_transaction() -> ${pyRef("collections.abc", "AsyncIterator")}[${pyRef("sqlalchemy.ext.asyncio", "AsyncSession")}]:`,
    `    """A session and a transaction of their own, whatever transaction surrounds the`,
    "    caller.  Commits when the block ends; the events raised inside are delivered",
    "    after the commit and dropped on a rollback.",
    `    """`,
    `    async with ${pyRef(PYM.dbEngine, "session_factory")}() as session:`,
    `        deferred: list[${pyRef("collections.abc", "Callable")}[[], ${pyRef("collections.abc", "Awaitable")}[None]]] = []`,
    `        token = ${pyRef(PYM.events, "post_commit")}.set(deferred)`,
    "        try:",
    "            yield session",
    "            await session.commit()",
    "            # Closed first: work the events trigger in turn runs inline.",
    `            ${pyRef(PYM.events, "post_commit")}.set(None)`,
    "            for work in deferred:",
    "                await work()",
    "            if deferred:",
    "                deferred.clear()",
    "                await session.commit()",
    "        except BaseException:",
    "            deferred.clear()",
    "            await session.rollback()",
    "            raise",
    "        finally:",
    `            ${pyRef(PYM.events, "post_commit")}.reset(token)`,
    "",
    "",
    `@${pyRef("contextlib", "asynccontextmanager")}`,
    `async def own_step(workflow: str, step: str, *, named: bool) -> ${pyRef("collections.abc", "AsyncIterator")}[${pyRef("sqlalchemy.ext.asyncio", "AsyncSession")}]:`,
    `    """A step that commits on its own.  A failure inside a named step block carries`,
    "    the block's name to the problem answer: the innermost named step wins.",
    `    """`,
    "    try:",
    "        async with own_transaction() as session:",
    "            yield session",
    "    except Exception as err:",
    "        _failed(workflow, step, err, named)",
    "        raise",
    `    ${log("stepCommitted", "workflow=workflow, step=step")}`,
    "",
    "",
    `@${pyRef("contextlib", "asynccontextmanager")}`,
    `async def joined_step(workflow: str, step: str, *, named: bool) -> ${pyRef("collections.abc", "AsyncIterator")}[None]:`,
    `    """A step that joins the transaction of the scope around it: nothing commits here."""`,
    "    try:",
    "        yield",
    "    except Exception as err:",
    "        _failed(workflow, step, err, named)",
    "        raise",
    "",
    "",
    "async def run_undos(workflow: str, undos: list[Undo]) -> None:",
    `    """Run the undos of the committed steps, newest first; one that fails is logged`,
    "    and the rest still run.",
    `    """`,
    "    while undos:",
    "        step, undo = undos.pop()",
    "        try:",
    "            await undo()",
    "        except Exception as err:",
    "            _failed(workflow, step, err, False)",
    "",
    "",
    "class Savepoint:",
    `    """A handler's own part of a transaction its caller holds.  Releasing it keeps`,
    "    the handler's writes; rolling it back discards them, and the events the handler",
    "    raised with them.",
    `    """`,
    "",
    "    def __init__(",
    "        self,",
    `        tx: ${pyRef("sqlalchemy.ext.asyncio", "AsyncSessionTransaction")},`,
    `        pending: list[${pyRef("collections.abc", "Callable")}[[], ${pyRef("collections.abc", "Awaitable")}[None]]] | None,`,
    "    ) -> None:",
    "        self._tx = tx",
    "        self._pending = pending",
    "        self._mark = 0 if pending is None else len(pending)",
    "",
    "    async def release(self) -> None:",
    "        await self._tx.commit()",
    "",
    "    async def rollback(self) -> None:",
    "        await self._tx.rollback()",
    "        if self._pending is not None:",
    "            del self._pending[self._mark :]",
    "",
    "",
    `async def open_savepoint(session: ${pyRef("sqlalchemy.ext.asyncio", "AsyncSession")}) -> Savepoint:`,
    `    return Savepoint(await session.begin_nested(), ${pyRef(PYM.events, "post_commit")}.get())`,
    "",
  );
}

/** The names an `undo` body reads that its enclosing scope binds: a closure
 *  declared in a loop body must take them by value. */
function capturedNames(body: readonly WorkflowStmtIR[]): string[] {
  const reads = new Set([
    ...refsRead(body, [], "param"),
    ...refsRead(body, [], "let"),
    ...refsRead(body, [], "match-binding"),
  ]);
  // An operation's receiver names a bound aggregate outside any expression.
  const everyRef = refsRead(body);
  for (const n of namesUsed(body)) if (!everyRef.has(n)) reads.add(n);
  const own = new Set(namesBound([body]));
  return [...reads].filter((n) => !own.has(n)).sort();
}

/** The `send` and `step` leaves of the Python workflow statement target. */
export function pyStepLeaves(
  cx: PyStepRendering,
  renderArg: (e: ExprIR) => string,
  /** True when a binding is read after it is bound. */
  live: (name: string) => boolean,
): Required<Pick<WorkflowStmtTarget, "send" | "step">> {
  const scopes: string[] = [cx.bodySession];
  let seq = 0;
  const current = (): string => scopes[scopes.length - 1]!;
  const wf = JSON.stringify(cx.workflow);

  const sentOf = (st: Extract<WorkflowStmtIR, { kind: "send" }>): SentRecordPy => {
    const sent = cx.records(st.context, st.record);
    if (!sent) {
      throw new Error(
        `workflow send of ${st.context}.${st.record}: the record has no request record (its one catcher is a workflow create or a paged handler)`,
      );
    }
    return sent;
  };

  /** `await <bus>.send(<session>, <Record>(…)[, current_user])`. */
  const callOf = (st: Extract<WorkflowStmtIR, { kind: "send" }>, session: string): string => {
    const sent = sentOf(st);
    const given = new Map(st.fields.map((f) => [f.name, f.value]));
    const args = sent.fields.flatMap((f) => {
      const v = given.get(f.name);
      const name = DOMAIN_NAMES.python.binding(f.name);
      if (v) return [`${name}=${renderArg(v)}`];
      if (f.default) return [`${name}=${renderArg(f.default)}`];
      return f.optional || f.type.kind === "optional" ? [`${name}=None`] : [];
    });
    const local = cx.spelling === "local";
    const record = local
      ? localRecordAlias(sent)
      : pyRef(sent.recordModule, sent.recordName, undefined);
    const send = local ? sent.busAlias : pyRef(sent.busModule, "send", sent.busAlias);
    const user = sent.usesUser ? ", current_user" : "";
    return `await ${send}(${session}, ${record}(${args.join(", ")})${user})`;
  };

  const bindOf = (st: Extract<WorkflowStmtIR, { kind: "send" }>): string =>
    st.result && live(st.result.name) ? `${DOMAIN_NAMES.python.binding(st.result.name)} = ` : "";

  const suite = (body: readonly string[], indent: string): string[] =>
    body.length > 0 ? [...body] : [`${indent}pass`];

  return {
    send: (st, indent) => {
      const step = cx.plan.get(st);
      const inner = `${indent}    `;
      const bind = bindOf(st);
      // A send inside a block runs on the block's session.
      if (!step) return [`${indent}${bind}${callOf(st, current())}`];
      seq += 1;
      const name = JSON.stringify(step.name);
      if (step.mode === "own-commit") {
        const session = `__s${seq}`;
        return [
          `${indent}async with ${S.own_step}(${wf}, ${name}, named=False) as ${session}:`,
          `${inner}${bind}${callOf(st, session)}`,
        ];
      }
      return [
        `${indent}async with ${S.joined_step}(${wf}, ${name}, named=False):`,
        `${inner}${bind}${callOf(st, current())}`,
      ];
    },

    step: (st, indent, render) => {
      const step = cx.plan.get(st);
      if (!step) throw new Error(`workflow step '${st.name}' has no entry in the step plan`);
      const name = JSON.stringify(st.name);
      const inner = `${indent}    `;
      seq += 1;
      const n = seq;
      if (step.mode === "joins") {
        return [
          `${indent}async with ${S.joined_step}(${wf}, ${name}, named=True):`,
          ...suite(render(st.body, inner), inner),
        ];
      }
      const session = `__s${n}`;
      scopes.push(session);
      const body = render(st.body, inner);
      scopes.pop();
      const out = [
        `${indent}async with ${S.own_step}(${wf}, ${name}, named=True) as ${session}:`,
        ...suite(body, inner),
      ];
      if (step.compensation === "undo" && st.compensation.kind === "undo") {
        const undo = st.compensation.body;
        seq += 1;
        const m = seq;
        const undoSession = `__s${m}`;
        scopes.push(undoSession);
        const undoBody = render(undo, `${inner}    `);
        scopes.pop();
        const fn = `__undo_${m}`;
        // A closure declared in a loop reads the iteration's values, not the
        // last ones: it takes them by value.
        const frozen = cx.inLoop.has(st)
          ? capturedNames(undo).map((c) => {
              const v = DOMAIN_NAMES.python.binding(c);
              return `${v}: ${PY.Any} = ${v}`;
            })
          : [];
        out.push(
          `${indent}async def ${fn}(${frozen.join(", ")}) -> None:`,
          `${inner}async with ${S.own_transaction}() as ${undoSession}:`,
          ...suite(undoBody, `${inner}    `),
          `${indent}${UNDO_LIST}.append((${name}, ${fn}))`,
        );
      }
      return out;
    },
  };
}

/** The `__undos` declaration of a body whose committed steps carry an `undo`. */
export function undoListDecl(indent: string): string {
  return `${indent}${UNDO_LIST}: list[${S.Undo}] = []`;
}

/** The statements a failure runs before it continues: the undos of the steps
 *  that have committed, newest first. */
export function runUndosLine(workflow: string, indent: string): string {
  return `${indent}await ${S.run_undos}(${JSON.stringify(workflow)}, ${UNDO_LIST})`;
}

/** The call that opens a sent handler's savepoint on its session. */
export const OPEN_SAVEPOINT = S.open_savepoint;

/** `snake(<context>)` bus alias a caller binds `send` under. */
export const busAliasOf = (context: string): string => `send_${snake(context)}`;
