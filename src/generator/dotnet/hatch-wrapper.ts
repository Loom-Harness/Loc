// The generated wrapper around a hand-written (`extern`) command / query
// handler, rendered from the plan fact `handlerHatch` (D-HATCH-CONTRACT).
//
// The plan decides the steps, the request the body receives and the context
// surface it reaches; this file only spells them in C#: the `requires` gates
// through the workflow statement target the bodied handlers use, the unit of
// work as the same `IUnitOfWork` transaction and `DomainEventDeferral` scope a
// bodied command handler opens, and the call as `Handle(request, ctx,
// cancellationToken)` inside a log event and an `Activity` named by the
// hatch's owner key.  The user's `[ExternHandler]` class implements the
// generated `I<Name>Handler` port, whose one method takes `(request, ctx)`;
// the request, the repositories and the context are declared beside the port.

import type { HandlerHatch } from "../../ir/plan/handler-hatch.js";
import type {
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  ExprIR,
  ParamIR,
  QueryHandlerIR,
} from "../../ir/types/loom-ir.js";
import { plural } from "../../util/naming.js";
import { renderDotnetLogCall } from "../_obs/render-dotnet.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../_workflow/stmt-target.js";
import { ROLE_ROOT } from "./layout.js";
import { renderCsType } from "./render-expr.js";
import { csWorkflowStmtTarget } from "./workflow-emit.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

const cs = DOMAIN_NAMES.csharp;
const BODY = "        ";

/** The `ActivitySource` every hand-written handler's span comes from; the
 *  generated host registers it with OpenTelemetry. */
export const hatchActivitySource = (ns: string): string => `${ns}.Hatch`;

/** The type the hand-written body takes as its first argument. */
export const hatchRequestName = (h: Handler): string => `${cs.type(h.name)}Request`;
/** The type the hand-written body takes as its second argument. */
export const hatchCtxName = (h: Handler): string => `${cs.type(h.name)}Ctx`;
/** The context's `Repositories` member: one property per repository. */
export const hatchReposName = (h: Handler): string => `${cs.type(h.name)}Repositories`;

/** The class field a repository is injected into on the generated handler.  The
 *  `Repository` suffix keeps it clear of the handler's own fixed members. */
const repoField = (repoName: string): string => `_${cs.stem(repoName)}Repository`;

export interface HatchWrapperEnv {
  readonly ns: string;
  /** The Mediator record's members in declared order: the one request record's
   *  fields, or the handler's parameters (the same list the route builds the
   *  record from). */
  readonly params: readonly ParamIR[];
  /** Renders a gate's expression against the Mediator `command`, the way the
   *  bodied handlers render theirs. */
  readonly renderArg: (e: ExprIR) => string;
}

/** The request record, the repositories record and the context class the
 *  hand-written body is handed.  They are declared next to the port. */
export function renderHatchContract(
  h: Handler,
  hatch: HandlerHatch,
  params: readonly ParamIR[],
): string {
  const fields = params.map((p) => `${renderCsType(p.type)} ${cs.prop(p.name)}`).join(", ");
  const repos = hatch.ctx.repositories
    .map((r) => `I${r.aggName}Repository ${cs.prop(r.repoName)}`)
    .join(", ");
  const user = hatch.ctx.principal;
  return `/// <summary>What the hand-written body receives as its request.</summary>
public sealed record ${hatchRequestName(h)}(${fields});

/// <summary>This context's repositories, by repository name, on the handler's unit of work.</summary>
public sealed record ${hatchReposName(h)}(${repos});

/// <summary>What the hand-written body reaches: this context's repositories (inside the
/// handler's unit of work), <c>Emit</c> for its events${user ? ", and the caller" : ""}.</summary>
public sealed class ${hatchCtxName(h)}
{
    private readonly Action<IDomainEvent> _emit;

    public ${hatchCtxName(h)}(${hatchReposName(h)} repositories, Action<IDomainEvent> emit${user ? ", User currentUser" : ""})
    {
        Repositories = repositories;
        _emit = emit;${user ? "\n        CurrentUser = currentUser;" : ""}
    }

    public ${hatchReposName(h)} Repositories { get; }
${user ? "\n    public User CurrentUser { get; }\n" : ""}
    /// <summary>Raises one of this context's events; it is dispatched once the unit of work has committed.</summary>
    public void Emit(IDomainEvent @event) => _emit(@event);
}`;
}

/** The statements of the Mediator handler's `Handle`, ending with the answer.
 *  The class declares `_impl`, `_events`, `_log`, `_activity`, one repository
 *  field per context repository, `_unitOfWork` when the plan holds a transaction and
 *  `_currentUser` when the plan puts the caller on `ctx`. */
export function renderHatchWrapper(
  h: Handler,
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  env: HatchWrapperEnv,
): string[] {
  const out: string[] = [];
  const hasReturn = h.returnType !== undefined;
  const retCs = h.returnType ? renderCsType(h.returnType) : "Unit";
  const owner = JSON.stringify(hatch.owner);
  const body = (...ls: string[]): void => {
    for (const l of ls) out.push(`${BODY}${l}`);
  };
  let holdsTransaction = false;
  let callLines: string[] = [];
  for (const step of hatch.steps) {
    switch (step.kind) {
      case "gates": {
        if (hatch.ctx.principal) body("var currentUser = _currentUser.User;");
        if (step.gates.length === 0) break;
        out.push(
          ...renderWorkflowStmtChunks(
            step.gates,
            csWorkflowStmtTarget(ctx, env.renderArg, false),
            BODY,
          ).flat(),
        );
        break;
      }
      case "unit-of-work": {
        holdsTransaction = step.transaction.holdsTransaction;
        const repos = hatch.ctx.repositories.map((r) => repoField(r.repoName)).join(", ");
        body(
          "var __emitted = new List<IDomainEvent>();",
          `var __request = new ${hatchRequestName(h)}(${env.params.map((p) => `command.${cs.prop(p.name)}`).join(", ")});`,
          `var __ctx = new ${hatchCtxName(h)}(new ${hatchReposName(h)}(${repos}), __emitted.Add${hatch.ctx.principal ? ", currentUser" : ""});`,
          ...(hasReturn ? [`${retCs} __result = default!;`] : []),
        );
        if (holdsTransaction) {
          body(
            "using var __deferral = DomainEventDeferral.Begin();",
            "await using var tx = await _unitOfWork.BeginTransactionAsync(cancellationToken);",
          );
        }
        break;
      }
      case "call": {
        callLines = [
          renderDotnetLogCall("externHandlerInvoked", [{ name: "handler", valueExpr: owner }]),
          `${hasReturn ? "__result = " : ""}await _impl.Handle(__request, __ctx, cancellationToken);`,
        ];
        break;
      }
      case "commit": {
        // The call and the commit share one guard: a raised error (the 501 of
        // an unimplemented body included) ends the span in error and rolls the
        // unit of work back, so it reaches neither the commit nor the events.
        // A query handler holds no unit of work, so it commits nothing.
        body(
          `using var __span = _activity.StartActivity(${owner});`,
          "try",
          "{",
          ...callLines.map((l) => `    ${l}`),
          ...(holdsTransaction ? ["    await tx.CommitAsync(cancellationToken);"] : []),
          "}",
          "catch (System.Exception)",
          "{",
          "    __span?.SetStatus(System.Diagnostics.ActivityStatusCode.Error);",
          ...(holdsTransaction ? ["    await tx.RollbackAsync(cancellationToken);"] : []),
          "    throw;",
          "}",
        );
        break;
      }
      case "events": {
        // The unit of work has committed: the aggregate events its
        // repositories buffered are released, then the ones `ctx.Emit` raised.
        if (holdsTransaction) body("await __deferral.FlushAsync(cancellationToken);");
        body(
          "foreach (var ev in __emitted)",
          "    await _events.DispatchAsync(ev, cancellationToken);",
        );
        break;
      }
      default: {
        const unreachable: never = step;
        return unreachable;
      }
    }
  }
  body(hasReturn ? "return __result;" : "return Unit.Value;");
  return out;
}

/** The generated Mediator handler class for a hand-written handler. */
export function renderHatchHandlerClass(
  h: Handler,
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  env: HatchWrapperEnv,
  kind: "Command" | "Query",
  handlerNs: string,
): string {
  const { ns } = env;
  const name = cs.type(h.name);
  const recName = `${name}${kind}`;
  const handlerName = `${name}Handler`;
  const ret = h.returnType ? renderCsType(h.returnType) : "Unit";
  const iface =
    kind === "Command"
      ? `ICommandHandler<${recName}, ${ret}>`
      : `IQueryHandler<${recName}, ${ret}>`;
  const holdsTransaction = hatch.steps.some(
    (s) => s.kind === "unit-of-work" && s.transaction.holdsTransaction,
  );
  const user = hatch.ctx.principal;
  const deps: { type: string; param: string; field: string }[] = [
    { type: `I${name}Handler`, param: "impl", field: "_impl" },
    ...hatch.ctx.repositories.map((r) => ({
      type: `I${r.aggName}Repository`,
      param: repoField(r.repoName).slice(1),
      field: repoField(r.repoName),
    })),
    ...(holdsTransaction
      ? [{ type: "IUnitOfWork", param: "unitOfWork", field: "_unitOfWork" }]
      : []),
    { type: "IDomainEventDispatcher", param: "events", field: "_events" },
    ...(user
      ? [{ type: "ICurrentUserAccessor", param: "currentUser", field: "_currentUser" }]
      : []),
    { type: `ILogger<${handlerName}>`, param: "log", field: "_log" },
  ];
  const aggUsings = [...new Set(hatch.ctx.repositories.map((r) => r.aggName))]
    .map((a) => `\nusing ${ns}.${ROLE_ROOT.Domain}.${plural(a)};`)
    .join("");
  return `// Auto-generated.
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Mediator;
using Microsoft.Extensions.Logging;
using ${ns}.${ROLE_ROOT.Domain}.Common;
using ${ns}.${ROLE_ROOT.Domain}.Events;
using ${ns}.${ROLE_ROOT.Domain}.Ids;
using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;
using ${ns}.${ROLE_ROOT.Domain}.Enums;${aggUsings}${user ? `\nusing ${ns}.Auth;` : ""}

namespace ${handlerNs};

public sealed class ${handlerName} : ${iface}
{
    private static readonly System.Diagnostics.ActivitySource _activity = new("${hatchActivitySource(ns)}");
${deps.map((d) => `    private readonly ${d.type} ${d.field};`).join("\n")}

    public ${handlerName}(${deps.map((d) => `${d.type} ${d.param}`).join(", ")})
    {
        ${deps.map((d) => `${d.field} = ${d.param};`).join("\n        ")}
    }

    public async ValueTask<${ret}> Handle(${recName} command, CancellationToken cancellationToken)
    {
${renderHatchWrapper(h, hatch, ctx, env).join("\n")}
    }
}
`;
}
