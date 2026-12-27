// Starting a workflow by dispatching a record to its `create`.
//
// A `command` record whose one catcher is a workflow `create` (ruling 416) is
// dispatched by STARTING that workflow: the create runs as the workflow's
// command route runs it, on the handle and event dispatcher the caller hands
// it.  Two callers reach a start:
//
//   * a workflow `send` of the record: the start is one step of the sending
//     body, which joins the sender's transaction like any other send;
//   * a `route … send <Ctx>.<Record>` whose record a create catches, at any
//     path but the workflow's own command route (`startedWorkflow` answers
//     that one with the wire it always had).
//
// What a start answers (rows 405 and 454): the create's declared result,
// else the started instance's id (the create's correlation parameter), else
// nothing.  `let w = send StartX` binds that answer, and a send whose start
// answers nothing binds nothing (`loom.workflow-send-handler`).
//
// A route reaches a start through `routeHandler` like any other handler: the
// start is seen as a `commandHandler` whose parameters, body and result are
// the create's (`startHandler`), so the request slots, the declared error
// statuses, the OpenAPI operation and a `test e2e` call read it as they read
// a handler.  Which backend renders a start is a target fact; the backends
// that do not refuse it (`loom.target-frozen-unsupported`).

import type { CommandHandlerIR, CreateIR, ParamIR, TypeIR, WorkflowIR } from "../types/loom-ir.js";
import { commandCreateCorrelationParam } from "../util/workflow-own-state.js";
import { type CommandBusContext, type HandlerBinding, handlerFor } from "./command-bus.js";

/** A record dispatched by starting a workflow. */
export interface WorkflowStart {
  /** The context that declares the record and the workflow. */
  readonly context: string;
  readonly record: string;
  readonly workflow: WorkflowIR;
  /** The create that catches the record. */
  readonly create: CreateIR;
  /** The workflow as this start runs it: its parameters, body and saves are
   *  the catching create's, whether or not that create is the one the
   *  workflow's command route serves. */
  readonly body: WorkflowIR;
}

/** What a start answers its caller. */
export type StartAnswer =
  | { readonly kind: "result"; readonly type: TypeIR }
  | { readonly kind: "instance-id"; readonly type: TypeIR; readonly param: ParamIR }
  | { readonly kind: "none" };

/** The start a bus binding stands for; undefined for a handler binding. */
export function workflowStartOf(
  ctx: CommandBusContext,
  caught: HandlerBinding,
): WorkflowStart | undefined {
  const ref = caught.handler;
  if (ref.form !== "workflow-create") return undefined;
  const workflow = ctx.workflows.find((w) => w.name === ref.workflow);
  const create = workflow?.creates.find(
    (c) => c.triggerKind === "command" && (c.name ?? "create") === ref.name,
  );
  if (!workflow || !create) return undefined;
  return {
    context: ctx.name,
    record: caught.record,
    workflow,
    create,
    body: {
      ...workflow,
      params: create.params,
      statements: create.statements,
      savesAtExit: create.savesAtExit,
      // The catching create is the facade every workflow reader takes the
      // body from: the one unnamed command create.
      creates: [
        { ...create, name: null },
        ...workflow.creates.filter(
          (c) => c !== create && !(c.name === null && c.triggerKind === "command"),
        ),
      ],
    },
  };
}

/** The start `record` is dispatched to in `ctx`: undefined when its one
 *  catcher is not a workflow `create` (or it has none, or several). */
export function workflowStartFor(
  ctx: CommandBusContext,
  record: string,
): WorkflowStart | undefined {
  const caught = handlerFor(ctx, record);
  return caught ? workflowStartOf(ctx, caught) : undefined;
}

/** What `start` answers: the create's declared result, else the started
 *  instance's id, else nothing. */
export function startAnswer(start: WorkflowStart): StartAnswer {
  const { create } = start;
  if (create.returnType && create.returnValue) return { kind: "result", type: create.returnType };
  const param = commandCreateCorrelationParam(start.body);
  const { workflow } = start;
  const field = workflow.stateFields.find((f) => f.name === workflow.correlationField);
  return param && field ? { kind: "instance-id", type: field.type, param } : { kind: "none" };
}

/** The start seen as the `commandHandler` a route reaches: the create's
 *  parameters, body and declared result, under the workflow's name. */
export function startHandler(start: WorkflowStart): CommandHandlerIR {
  const { create } = start;
  return {
    name: start.workflow.name,
    params: create.params,
    extern: false,
    ...(create.rateLimit ? { rateLimit: create.rateLimit } : {}),
    statements: create.statements,
    savesAtExit: create.savesAtExit,
    returnTags: create.returnTags,
    ...(create.returnType ? { returnType: create.returnType } : {}),
    ...(create.returnValue ? { returnValue: create.returnValue } : {}),
  };
}

/** The answer to a command start of a workflow whose key already has an
 *  instance.  It has its own code, so a page tells "already started" (show the
 *  instance) from the state gate's "not allowed now". */
export const WORKFLOW_STARTED = {
  status: 409,
  code: "problem.workflow-already-started",
  /** What a form shows. */
  text: "This has already been started.",
} as const;
