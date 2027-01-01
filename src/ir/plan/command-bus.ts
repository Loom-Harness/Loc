// Which handler catches a command or query record.
//
// A `command` or `query` record is dispatched to exactly one handler: a
// `commandHandler` / `queryHandler` whose only parameter is that record, or a
// workflow `create` whose only parameter is that command record.  Which one
// catches a record is a decision, not a style: two backends resolving it
// differently would send the same request to different code.  It is made once
// here, and each backend renders the answer into its own dispatch.
//
// A workflow whose primary `create` takes its parameters positionally catches
// an implicit `Start<W>` command record built from those parameters (no
// declaration names it; a declared record of that name wins).  A route sends
// it as `route POST "/workflows/<w>" send C.Start<W>`, and the workflow's
// command route answers that slot on every target with the wire it always had.
//
// `handlersOf` lists every candidate, so the validator can refuse zero and two
// or more; `handlerFor` answers only when there is exactly one.  A handler of
// the wrong kind (a `commandHandler` taking a `query` record) is not a
// candidate for that record.

import { snake, upperFirst } from "../../util/naming.js";
import { type OpIdTokens, opHandler } from "../../util/openapi-ids.js";
import type {
  BoundedContextIR,
  CommandHandlerIR,
  CreateIR,
  FieldIR,
  ParamIR,
  PayloadIR,
  QueryHandlerIR,
  TypeIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { facadeCreate } from "../util/workflow-own-state.js";

/** A record is a write or a read. */
export type RecordKind = "command" | "query";

/** The declaration that catches a record. */
export type HandlerRef =
  | { form: "commandHandler"; name: string }
  | { form: "queryHandler"; name: string }
  | { form: "workflow-create"; name: string; workflow: string };

export interface HandlerBinding {
  kind: RecordKind;
  /** The context that declares both the record and its handler. */
  context: string;
  record: string;
  handler: HandlerRef;
  /** The handler's declared return type: set on a `commandHandler` that
   *  declares one and on every `queryHandler`; undefined for a handler that
   *  answers nothing and for a workflow `create`, whose answer is its own. */
  returnType?: TypeIR;
}

export type CommandBusContext = Pick<
  BoundedContextIR,
  "name" | "payloads" | "commandHandlers" | "queryHandlers" | "workflows" | "derivedSurface"
>;

/** The record a handler or create takes as its only parameter, when it is a
 *  `command` / `query` record of the wanted kind. */
function soleRecordParam(params: readonly ParamIR[], kind: RecordKind): string | undefined {
  if (params.length !== 1) return undefined;
  const t = params[0]?.type;
  return t?.kind === "entity" && t.declKind === kind ? t.name : undefined;
}

/** Every declaration of `ctx` that catches a record, or with `only` the ones that catch
 *  that record: a reader that asks per route builds nothing for the others. */
function bindings(ctx: CommandBusContext, only?: string): HandlerBinding[] {
  const out: HandlerBinding[] = [];
  const bind = (
    kind: RecordKind,
    record: string | undefined,
    handler: HandlerRef,
    returnType?: TypeIR,
  ): void => {
    if (record === undefined || (only !== undefined && record !== only)) return;
    out.push({
      kind,
      context: ctx.name,
      record,
      handler,
      ...(returnType === undefined ? {} : { returnType }),
    });
  };
  for (const h of ctx.commandHandlers as readonly CommandHandlerIR[]) {
    bind(
      "command",
      soleRecordParam(h.params, "command"),
      { form: "commandHandler", name: h.name },
      h.returnType,
    );
  }
  for (const h of ctx.queryHandlers as readonly QueryHandlerIR[]) {
    bind(
      "query",
      soleRecordParam(h.params, "query"),
      { form: "queryHandler", name: h.name },
      h.returnType,
    );
  }
  for (const wf of ctx.workflows as readonly WorkflowIR[]) {
    for (const c of wf.creates as readonly CreateIR[]) {
      if (c.triggerKind !== "command") continue;
      bind("command", soleRecordParam(c.params, "command"), {
        form: "workflow-create",
        name: c.name ?? "create",
        workflow: wf.name,
      });
    }
  }
  for (const { workflow, create, record } of implicitStartRecords(ctx, only)) {
    bind("command", record.name, {
      form: "workflow-create",
      name: create.name ?? "create",
      workflow: workflow.name,
    });
  }
  return out;
}

/** The implicit record a positional workflow `create` catches: `Start<W>` for
 *  the unnamed one, `<Name><W>` for `create <name>(…)` (`create raise(…)` on
 *  `Escalation` → `RaiseEscalation`). */
export function startRecordName(workflow: string, createName: string | null = null): string {
  return `${upperFirst(createName ?? "start")}${upperFirst(workflow)}`;
}

/** The operationId tokens of the command route `wf` is started by: the name of the
 *  record its create catches, as for every other handler's route.  It is the name
 *  a page or a test calls the start by (`Api.startTwice(…)`), so a client
 *  generated from the contract reads the same one. */
export function workflowStartOperation(wf: WorkflowIR): OpIdTokens {
  const create = facadeCreate(wf);
  return opHandler(
    soleRecordParam(create?.params ?? [], "command") ??
      startRecordName(wf.name, create?.name ?? null),
  );
}

/** The implicit record of each command-triggered `create` that takes its
 *  parameters positionally (`Start<W>`, `<Name><W>` for a named one): a
 *  `command` record of those parameters, in order.  A context that declares a
 *  record of that name keeps its own, and that create catches none.  With `only`, the
 *  one of that name. */
export function implicitStartRecords(
  ctx: CommandBusContext,
  only?: string,
): readonly {
  readonly workflow: WorkflowIR;
  readonly create: CreateIR;
  readonly record: PayloadIR;
}[] {
  const out: { workflow: WorkflowIR; create: CreateIR; record: PayloadIR }[] = [];
  for (const workflow of ctx.workflows as readonly WorkflowIR[]) {
    // Every create a command route serves: the unnamed command create (else the
    // first create when it is a named command create), and each further named
    // command create.
    const creates = workflow.creates as readonly CreateIR[];
    for (const create of creates.filter((c) => c.triggerKind === "command")) {
      if (soleRecordParam(create.params, "command") !== undefined) continue;
      const name = startRecordName(workflow.name, create.name);
      if (only !== undefined && name !== only) continue;
      if ((ctx.payloads ?? []).some((p) => p.name === name)) continue;
      const fields: FieldIR[] = create.params.map((p) => ({
        name: p.name,
        type: p.type,
        optional: p.type.kind === "optional",
        ...(p.default ? { default: p.default } : {}),
      }));
      out.push({ workflow, create, record: { name, kind: "command", fields, synthesized: true } });
    }
  }
  return out;
}

/** The `command` / `query` record named `name` a route or send can carry in
 *  `ctx`: a declared one, else a workflow's implicit `Start<W>`. */
export function sentRecord(ctx: CommandBusContext, name: string): PayloadIR | undefined {
  return (
    (ctx.payloads ?? []).find(
      (p) => p.name === name && (p.kind === "command" || p.kind === "query"),
    ) ?? implicitStartRecords(ctx, name)[0]?.record
  );
}

/** `/workflows/<w>` — a workflow's command route path, below the api base. */
export function workflowCommandPath(workflow: string, createName: string | null = null): string {
  return `/workflows/${snake(workflow)}${createName === null ? "" : `/${snake(createName)}`}`;
}

/** Every declaration that catches `record`, in declaration order: command
 *  handlers, then query handlers, then workflow creates. */
export function handlersOf(ctx: CommandBusContext, record: string): HandlerBinding[] {
  return bindings(ctx, record);
}

/** The one handler that catches `record`; undefined when none or several do
 *  (the validator refuses both). */
export function handlerFor(ctx: CommandBusContext, record: string): HandlerBinding | undefined {
  const all = handlersOf(ctx, record);
  return all.length === 1 ? all[0] : undefined;
}

/** The records a context's bus dispatches: each `command` / `query` record
 *  with its one handler, in the order the records are declared.  A record
 *  without exactly one handler has no entry. */
export function busEntries(ctx: CommandBusContext): HandlerBinding[] {
  // One scan of the context's catchers, not one per record: every emitter asks
  // for entries per handler and per route, so a per-record scan is cubic.
  const byRecord = new Map<string, HandlerBinding[]>();
  for (const b of bindings(ctx)) {
    const all = byRecord.get(b.record);
    if (all) all.push(b);
    else byRecord.set(b.record, [b]);
  }
  const out: HandlerBinding[] = [];
  for (const p of ctx.payloads as readonly PayloadIR[]) {
    if (p.kind !== "command" && p.kind !== "query") continue;
    const all = byRecord.get(p.name);
    if (all?.length === 1 && all[0]!.kind === p.kind) out.push(all[0]!);
  }
  return out;
}

/** The bus entry a `commandHandler` / `queryHandler` is dispatched through:
 *  the record it is the one catcher of.  Undefined for a handler that takes
 *  no record, or shares its record with another catcher.  Each backend's
 *  `dispatch<Record>` entry exists exactly for these handlers. */
export function dispatchedRecord(
  ctx: CommandBusContext,
  handler: string,
): HandlerBinding | undefined {
  return busEntries(ctx).find(
    (b) => b.handler.form !== "workflow-create" && b.handler.name === handler,
  );
}
