// -------------------------------------------------------------------------
// Shared "does this workflow expose an HTTP command route?" predicate.
//
// A workflow exposes a POST command surface when its facade — the primary
// unnamed command-triggered create, else the first create — is
// command-triggered.  A workflow whose facade is event-triggered
// (`create(e: Event)`) is a reactor / saga started by an event and invoked
// only by the in-process dispatcher, never by an HTTP call, so it has no
// command route.  A create-less workflow keeps an empty route.
//
// It lives at IR level (`ir/util/`) so every backend imports it DOWN the
// pipeline — the Hono, .NET, and Python workflow emitters each carried a
// byte-identical copy of this rule (the `page-kind.ts` precedent).  Pure,
// platform-neutral, browser-safe.
// -------------------------------------------------------------------------

import { snake } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import {
  type CreateIR,
  type EnrichedBoundedContextIR,
  type ExprIR,
  type ReturnTag,
  type TypeIR,
  type WorkflowIR,
  workflowEmitsCommandRoute,
} from "../types/loom-ir.js";
import { type EntryResult, entryResult } from "./entry-result.js";

/** The create the command route serves — the primary unnamed command-triggered
 *  create, else the first create (the `WorkflowIR.params`/`statements` facade).
 *  File-local twin of `workflow-own-state.ts`'s exported `facadeCreate`, which
 *  imports THIS module (so it cannot be imported back without a cycle). */
function routedCreate(wf: WorkflowIR): CreateIR | undefined {
  return wf.creates.find((c) => c.name === null && c.triggerKind === "command") ?? wf.creates[0];
}

/** One command start of a workflow: a route and the create it runs. */
export interface CommandStart {
  /** The workflow as this start's route sees it: that create's params, body
   *  and saves in the facade fields, so every reader of a command route
   *  (path, result, correlation key, write plan) answers for this create. */
  wf: WorkflowIR;
  /** The create's name, on a named create routed beside the workflow's own
   *  start; it qualifies the operation id and the request record. */
  beside?: string;
}

/** Every command start of `wf`: its own route (the unnamed create, else the
 *  first) and one for each further named command `create`, at
 *  `/workflows/<w>/<name>`. */
export function commandStarts(wf: WorkflowIR): CommandStart[] {
  const main = routedCreate(wf);
  const own: CommandStart[] = workflowEmitsCommandRoute(wf) ? [{ wf }] : [];
  const beside = (wf.creates ?? []).flatMap((c): CommandStart[] =>
    c === main || c.triggerKind !== "command" || c.name === null
      ? []
      : [
          {
            wf: {
              ...wf,
              params: c.params,
              statements: c.statements,
              savesAtExit: c.savesAtExit,
              creates: [c],
            },
            beside: c.name,
          },
        ],
  );
  return [...own, ...beside];
}

/** `/workflows/<w>[/<name>]` — the command route's path below the api base.  A
 *  start served by a NAMED create (`create raise(…)`) is routed under its name,
 *  so the path says which entry it runs; the unnamed start keeps the workflow's
 *  own path.  Every reader of the run path takes it from here. */
export function workflowRunPath(wf: WorkflowIR): string {
  const c = routedCreate(wf);
  const named = c?.name && c.triggerKind === "command" ? `/${snake(c.name)}` : "";
  return `/workflows/${snake(wf.name)}${named}`;
}

/** True when the workflow has an HTTP command surface (a POST route) — the
 *  one rule lives in `workflowEmitsCommandRoute` (`loom-ir.ts`). */
export const emitsCommandRoute: (wf: WorkflowIR) => boolean = workflowEmitsCommandRoute;

/** The declared result of the workflow's command route — `create(…): T { …
 *  return <expr> }` on the create the route serves.  When present the route
 *  answers 200 with `value` as its JSON body; absent ⇒ the unchanged 204.  Every
 *  backend's workflow-route emitter reads this one predicate, so "does this
 *  route return a body" cannot drift between them. */
export function commandCreateResult(
  wf: WorkflowIR,
): { type: TypeIR; value: ExprIR; returnTags?: ReturnTag[] } | undefined {
  if (!emitsCommandRoute(wf)) return undefined;
  const c = routedCreate(wf);
  return c?.returnType && c.returnValue
    ? {
        type: c.returnType,
        value: c.returnValue,
        ...(c.returnTags ? { returnTags: c.returnTags } : {}),
      }
    : undefined;
}

/** The route segment of the aggregate a successful start created, when the
 *  workflow's command route answers with its id: a client opens that record
 *  once the run succeeds. */
export function workflowResultSegment(wf: WorkflowIR): string | undefined {
  const t = commandCreateResult(wf)?.type;
  return t?.kind === "id" ? routeSegmentFor(t.targetName) : undefined;
}

/** The expected-failure result (`T or E`) of the workflow's command route, as
 *  the leaves every backend renders (`entry-result.ts`). */
export function commandCreateEntryResult(wf: WorkflowIR): EntryResult | undefined {
  const r = commandCreateResult(wf);
  return r
    ? entryResult({ returnType: r.type, returnValue: r.value, returnTags: r.returnTags })
    : undefined;
}

/** The command-route-bearing workflows of a context (filter helper). */
export function commandWorkflowsOf(ctx: EnrichedBoundedContextIR): WorkflowIR[] {
  return ctx.workflows.filter(emitsCommandRoute);
}
