import { type WorkflowStep, workflowSteps } from "../../ir/plan/workflow-steps.js";
import type {
  ExprIR,
  FieldIR,
  ParamIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../ir/util/walk.js";
import { renderDotnetLogCall } from "../_obs/render-dotnet.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import type { WorkflowStmtTarget } from "../_workflow/stmt-target.js";
import { renderCsType } from "./render-expr.js";
import { ROLE_ROOT } from "./layout.js";

// ---------------------------------------------------------------------------
// Workflow `send` and `step` → ASP.NET + Mediator.
//
// Every decision comes from the plan (`workflowSteps`: a step's mode and
// compensation; `sendPrincipal`: whose `currentUser` the dispatch is given):
//
//   own-commit  the unit runs in a scope no transaction of this body holds.  A
//               lone send gets a DI scope and a deferral of its own: the
//               record's handler opens and commits its own transaction, and its
//               events go out after it.  A `step` block gets ONE scope and ONE
//               transaction opened at `{` and committed at `}`; each send
//               inside dispatches in that scope, its handler joins the open
//               transaction (`IUnitOfWork.BeginTransactionAsync`), and the
//               events go out once the block has committed.
//   joins       the send / block dispatches through the sender of the
//               enclosing scope: nothing commits here.
//
// `undo { … }` is a closure pushed on the body's undo list once its own-commit
// step has committed; the body runs the list newest first when something after
// it fails.  Its sends run as one transaction of their own.
// ---------------------------------------------------------------------------

/** The generated helper's file, beside the workflow handlers. */
export const STEPS_HELPER_PATH = `${ROLE_ROOT.Application}/Workflows/WorkflowSteps.cs`;

/** The record a send dispatches to: the C# type of the handler's request and
 *  its parameters in constructor order. */
export interface SentRecordCs {
  /** The request record's fully qualified C# type. */
  readonly type: string;
  /** The request's constructor parameters, in order. */
  readonly params: readonly ParamIR[];
  /** The declared fields of the sent `command` / `query` record: the omitted
   *  ones take their default. */
  readonly fields: readonly FieldIR[];
}

/** Resolves `<context>.<record>` to the request the record's handler takes;
 *  undefined when the record's one catcher has no request type (a workflow
 *  `create`). */
export type SentRecordResolver = (context: string, record: string) => SentRecordCs | undefined;

export interface StepRendering {
  readonly workflow: string;
  /** The step plan of the body being rendered, by statement. */
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  readonly records: SentRecordResolver;
  /** The root namespace. */
  readonly ns: string;
  /** The body's sends run as the system principal (a reaction, with a user model). */
  readonly systemPrincipal: boolean;
  /** The C# expression of the sender the body itself dispatches through. */
  readonly bodySender: string;
  /** The body's list of undo closures. */
  readonly undoList: string;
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

/** True when a body binds a send's `T or E` result, whose union family lives
 *  in the entry-result namespace. */
export function bindsSentUnion(statements: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const st of statements)
    walkWorkflowStmtsDeep(st, (n) => {
      if (n.kind === "send" && n.result?.type.kind === "union") found = true;
    });
  return found;
}

/** The step plan of one body, and what its rendering needs injected. */
export interface BodySteps {
  readonly plan: ReadonlyMap<WorkflowStmtIR, WorkflowStep>;
  /** Some unit runs in a scope of its own. */
  readonly needsScopeFactory: boolean;
  /** Some unit dispatches through the body's own sender. */
  readonly needsSender: boolean;
  /** Some committed step carries `undo { … }`. */
  readonly hasUndo: boolean;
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
  return {
    plan: new Map(steps.map((s) => [s.stmt, s])),
    needsScopeFactory: steps.some((s) => s.mode === "own-commit"),
    needsSender: steps.some((s) => s.mode === "joins"),
    hasUndo: steps.some((s) => s.mode === "own-commit" && s.compensation === "undo"),
  };
}

/** `Application/Workflows/WorkflowSteps.cs`: the step runner and the failure
 *  that carries a step's name to the exception filter. */
export function renderWorkflowStepsHelper(ns: string): string {
  const failed = (step: string) =>
    renderDotnetLogCall("stepFailed", [
      { name: "workflow", valueExpr: "workflow" },
      { name: "step", valueExpr: step },
      { name: "error", valueExpr: "err.Message" },
    ]);
  const committed = renderDotnetLogCall("stepCommitted", [
    { name: "workflow", valueExpr: "workflow" },
    { name: "step", valueExpr: "step" },
  ]);
  return `// Auto-generated.
using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging;

namespace ${ns}.${ROLE_ROOT.Application}.Workflows;

/// <summary>A failure inside a named workflow step: the failure itself, and the
/// step it happened in.  The exception filter answers the failure's own problem
/// with the step's name added.</summary>
public sealed class StepFailedException : Exception
{
    public string Step { get; }
    public StepFailedException(string step, Exception failure) : base(failure.Message, failure) => Step = step;
}

/// <summary>The undo of a committed step.</summary>
public sealed record StepUndo(string Step, Func<Task> Run);

public static class WorkflowSteps
{
    /// <summary>Runs one step.  A step that commits on its own logs
    /// <c>step_committed</c>; a failure is logged and rethrown, and a failure
    /// inside a named step block carries the name of the block.</summary>
    public static async Task RunAsync(ILogger _log, string workflow, string step, bool commits, bool named, Func<Task> run)
    {
        try
        {
            await run();
            if (commits) ${committed}
        }
        catch (Exception err)
        {
            ${failed("step")}
            if (named && err is not StepFailedException) throw new StepFailedException(step, err);
            throw;
        }
    }

    public static async Task<T> RunAsync<T>(ILogger _log, string workflow, string step, bool commits, bool named, Func<Task<T>> run)
    {
        try
        {
            var result = await run();
            if (commits) ${committed}
            return result;
        }
        catch (Exception err)
        {
            ${failed("step")}
            if (named && err is not StepFailedException) throw new StepFailedException(step, err);
            throw;
        }
    }

    /// <summary>Runs the undos of the committed steps, newest first; one that
    /// fails is logged and the rest still run.</summary>
    public static async Task RunUndosAsync(ILogger _log, string workflow, List<StepUndo> undos)
    {
        for (var i = undos.Count - 1; i >= 0; i--)
        {
            var undo = undos[i];
            try
            {
                await undo.Run();
            }
            catch (Exception err)
            {
                ${failed("undo.Step")}
            }
        }
        undos.Clear();
    }
}
`;
}

/** The `send` and `step` leaves of the .NET workflow statement target. */
export function dotnetStepLeaves(
  cx: StepRendering,
  renderArg: (e: ExprIR) => string,
): Required<Pick<WorkflowStmtTarget, "send" | "step">> {
  const senders: string[] = [cx.bodySender];
  const hoisted = new Set<string>();
  let seq = 0;
  const current = (): string => senders[senders.length - 1]!;
  const wf = JSON.stringify(cx.workflow);
  const uow = `global::${cx.ns}.${ROLE_ROOT.Domain}.Common.IUnitOfWork`;
  const auth = `global::${cx.ns}.Auth.User`;

  const sendOf = (st: Extract<WorkflowStmtIR, { kind: "send" }>): string => {
    const sent = cx.records(st.context, st.record);
    if (!sent) {
      throw new Error(
        `workflow send of ${st.context}.${st.record}: the record has no request type (its one catcher is a workflow create)`,
      );
    }
    const given = new Map(st.fields.map((f) => [f.name, f.value]));
    const declared = new Map(sent.fields.map((f) => [f.name, f]));
    const args = sent.params.map((p) => {
      const v = given.get(p.name);
      if (v) return renderArg(v);
      const f = declared.get(p.name);
      if (f?.default) return renderArg(f.default);
      return f?.optional || f?.type.kind === "optional" ? "null" : "default!";
    });
    return `new ${sent.type}(${args.join(", ")})`;
  };

  /** `let` a block's sends bind, declared ahead of the block so the
   *  statements after it (and an `undo` closure) see them. */
  const hoistLets = (body: readonly WorkflowStmtIR[], indent: string): string[] =>
    body.flatMap((s) => {
      if (s.kind !== "send" || !s.result) return [];
      const name = DOMAIN_NAMES.csharp.binding(s.result.name);
      hoisted.add(name);
      return [`${indent}${renderCsType(s.result.type)} ${name} = default!;`];
    });

  const principal = (indent: string): string[] =>
    cx.systemPrincipal
      ? [`${indent}using var __principal = ${auth}.EnterEventOrigin(${auth}.CurrentEventOrigin());`]
      : [];

  /** One own-commit unit: a scope, a deferral and, for a block, one
   *  transaction; `inner` renders its statements against `sender`. */
  const ownUnit = (
    indent: string,
    n: number,
    transaction: boolean,
    inner: (at: string, sender: string) => string[],
  ): string[] => {
    const scope = `__scope${n}`;
    const sender = `__sender${n}`;
    const deferral = `__deferral${n}`;
    const tx = `__tx${n}`;
    const at = transaction ? `${indent}    ` : indent;
    senders.push(sender);
    const body = inner(at, sender);
    senders.pop();
    return [
      `${indent}await using var ${scope} = _scopeFactory.CreateAsyncScope();`,
      `${indent}var ${sender} = ${scope}.ServiceProvider.GetRequiredService<ISender>();`,
      `${indent}using var ${deferral} = DomainEventDeferral.Begin();`,
      ...principal(indent),
      ...(transaction
        ? [
            `${indent}await using var ${tx} = await ${scope}.ServiceProvider.GetRequiredService<${uow}>().BeginTransactionAsync(cancellationToken);`,
            `${indent}try`,
            `${indent}{`,
            ...body,
            `${indent}    await ${tx}.CommitAsync(cancellationToken);`,
            `${indent}}`,
            `${indent}catch`,
            `${indent}{`,
            `${indent}    await ${tx}.RollbackAsync(cancellationToken);`,
            `${indent}    throw;`,
            `${indent}}`,
          ]
        : body),
      `${indent}await ${deferral}.FlushAsync(cancellationToken);`,
    ];
  };

  return {
    send: (st, indent) => {
      const step = cx.plan.get(st);
      const inner = `${indent}    `;
      const dispatch = (sender: string) => `${sender}.Send(${sendOf(st)}, cancellationToken)`;
      const bind = st.result ? DOMAIN_NAMES.csharp.binding(st.result.name) : undefined;
      const declare = (): string =>
        bind === undefined ? "" : hoisted.has(bind) ? `${bind} = ` : `var ${bind} = `;
      if (!step) {
        // A send inside a block joins the block's scope.
        return [`${indent}${declare()}await ${dispatch(current())};`];
      }
      const head = `await WorkflowSteps.RunAsync(_log, ${wf}, ${JSON.stringify(step.name)}, ${step.mode === "own-commit"}, false, async () =>`;
      if (step.mode === "joins") {
        return [
          bind === undefined
            ? `${indent}${head} { await ${dispatch(current())}; });`
            : `${indent}${declare()}${head} await ${dispatch(current())});`,
        ];
      }
      seq += 1;
      const n = seq;
      const unit = ownUnit(inner, n, false, (at, sender) => [
        `${at}${bind === undefined ? "" : `var __result${n} = `}await ${dispatch(sender)};`,
      ]);
      if (bind !== undefined) unit.push(`${inner}return __result${n};`);
      return [`${indent}${declare()}${head}`, `${indent}{`, ...unit, `${indent}});`];
    },

    step: (st, indent, render) => {
      const step = cx.plan.get(st);
      if (!step) throw new Error(`workflow step '${st.name}' has no entry in the step plan`);
      const name = JSON.stringify(st.name);
      const own = step.mode === "own-commit";
      const inner = `${indent}    `;
      const out = hoistLets(st.body, indent);
      if (!own) {
        out.push(
          `${indent}await WorkflowSteps.RunAsync(_log, ${wf}, ${name}, false, true, async () =>`,
          `${indent}{`,
          ...render(st.body, inner),
          `${indent}});`,
        );
        return out;
      }
      seq += 1;
      const n = seq;
      out.push(
        `${indent}await WorkflowSteps.RunAsync(_log, ${wf}, ${name}, true, true, async () =>`,
        `${indent}{`,
        ...ownUnit(inner, n, true, (at) => render(st.body, at)),
        `${indent}});`,
      );
      if (step.compensation === "undo" && st.compensation.kind === "undo") {
        const undo = st.compensation.body;
        seq += 1;
        const m = seq;
        out.push(
          `${indent}${cx.undoList}.Add(new StepUndo(${name}, async () =>`,
          `${indent}{`,
          ...ownUnit(inner, m, true, (at) => render(undo, at)),
          `${indent}}));`,
        );
      }
      return out;
    },
  };
}

/** A body's statements wrapped so a failure after a committed step runs the
 *  undo closures it pushed, newest first, and then rethrows the failure. */
export function undoFrame(lines: readonly string[], workflow: string, undoList: string): string[] {
  return [
    `        var ${undoList} = new List<StepUndo>();`,
    "        try",
    "        {",
    ...lines.map((l) => (l === "" ? l : `    ${l}`)),
    "        }",
    "        catch",
    "        {",
    `            await WorkflowSteps.RunUndosAsync(_log, ${JSON.stringify(workflow)}, ${undoList});`,
    "            throw;",
    "        }",
  ];
}
