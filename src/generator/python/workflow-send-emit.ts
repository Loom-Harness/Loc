import type { ExprIR, FieldIR, WorkflowIR, WorkflowStmtIR } from "../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../ir/util/walk.js";
import { lines } from "../../util/code-builder.js";
import { snake } from "../../util/naming.js";
import { PY_IMPORTS, pyRef } from "../_imports/python.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import type { WorkflowStmtTarget } from "../_workflow/stmt-target.js";
import { PYM } from "./layout.js";

// ---------------------------------------------------------------------------
// Workflow `send` -> FastAPI + SQLAlchemy.
//
// A send is the context bus's `send` on the session the body runs on: the
// sent handler joins the body's transaction, and the body's own commit makes
// it durable.  A sent handler that answers an expected failure rolls back to a
// savepoint it took on entry (`open_savepoint`), so it undoes its own work
// only.  `sendPrincipal` says whose `current_user` the dispatch is given.
// ---------------------------------------------------------------------------

/** The generated module the handler savepoint lives in. */
export const SAVEPOINT_MODULE = PYM.dbSavepoint;

const S = {
  open_savepoint: pyRef(SAVEPOINT_MODULE, "open_savepoint"),
} as const;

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

export interface PySendRendering {
  readonly records: SentRecordResolver;
  readonly spelling: SentSpelling;
  /** The session the body itself runs on. */
  readonly bodySession: string;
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

/** True when some workflow of `contexts` holds a workflow `send`. */
export function contextsHoldSends(
  contexts: readonly { readonly workflows: readonly WorkflowIR[] }[],
): boolean {
  let found = false;
  for (const ctx of contexts)
    for (const wf of ctx.workflows)
      for (const body of workflowBodies(wf))
        for (const st of body)
          walkWorkflowStmtsDeep(st, (n) => {
            if (n.kind === "send") found = true;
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

/** The sends of one body, and what its rendering needs. */
export interface BodySends {
  /** The records its sends dispatch. */
  readonly sent: readonly { readonly context: string; readonly record: string }[];
}

/** The sends of `statements`; undefined when the body holds none. */
export function bodySends(statements: readonly WorkflowStmtIR[]): BodySends | undefined {
  const sent = sendsOf(statements).map((s) => ({ context: s.context, record: s.record }));
  return sent.length === 0 ? undefined : { sent };
}

/** The function-local imports a body that spells its sends `local` opens with:
 *  each sent record's class and bus, in a stable order. */
export function localSendImports(
  sends: readonly BodySends[],
  records: SentRecordResolver,
  indent: string,
): string[] {
  const out = new Set<string>();
  for (const s of sends)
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

/** The `send` leaf of the Python workflow statement target. */
export function pySendLeaf(
  cx: PySendRendering,
  renderArg: (e: ExprIR) => string,
  /** True when a binding is read after it is bound. */
  live: (name: string) => boolean,
): Required<Pick<WorkflowStmtTarget, "send">> {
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

  return {
    send: (st, indent) => [`${indent}${bindOf(st)}${callOf(st, cx.bodySession)}`],
  };
}

/** `app/platform/db/savepoint.py`: the savepoint of a joined handler. */
export function renderPySavepoint(): string {
  return lines(
    `"""The savepoint of a handler that runs in its caller's transaction.  Auto-generated."""`,
    "",
    PY_IMPORTS,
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

/** `snake(<context>)` bus alias a caller binds `send` under. */
export const busAliasOf = (context: string): string => `send_${snake(context)}`;

/** The call that opens a sent handler's savepoint on its session. */
export const OPEN_SAVEPOINT = S.open_savepoint;
