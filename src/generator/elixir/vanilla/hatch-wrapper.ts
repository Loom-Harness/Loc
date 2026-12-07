// The generated wrapper around a hand-written (`extern`) command / query
// handler, rendered from the plan fact `handlerHatch` (D-HATCH-CONTRACT).
//
// The plan decides the steps, the request the body receives and the context
// surface it reaches; this file only spells them in Elixir / Phoenix.  The
// wrapper is the handler's `run/1,2` module (the entry the routes controller
// and the command bus call): it checks the gates through the same statement
// lowering a bodied handler's `requires` use, opens the unit of work as the
// ambient `Repo.transaction`, calls the user-owned body as `handle(request,
// ctx)` through the generated `<Handler>Port` behaviour inside a log event and a
// span named by the hatch's owner key, and lets `<App>.Platform.PostCommit` dispatch what
// `ctx.emit` raised once the transaction has committed.

import type { HandlerHatch, HatchGateIR } from "../../../ir/plan/handler-hatch.js";
import type {
  CommandHandlerIR,
  EnrichedBoundedContextIR,
  QueryHandlerIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { requestRecordFor } from "../../../ir/util/handler-contracts.js";
import { renderPhoenixLogCall } from "../../_obs/render-phoenix.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { areaNamespace, platformModule } from "../layout.js";
import type { RenderCtx } from "../render-expr.js";
import { lowerStatements } from "./workflow-execution-emit.js";

const N = DOMAIN_NAMES.elixir;

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The three modules of a hand-written handler: the generated wrapper the
 *  routes and the bus call, the generated port behaviour, and the user's impl. */
export function hatchModules(
  appModule: string,
  ctx: EnrichedBoundedContextIR,
  h: Handler,
): { handler: string; port: string; impl: string } {
  const handler = `${appModule}.${areaNamespace(N.type(ctx.name), "handlers")}.${N.type(h.name)}`;
  return { handler, port: `${handler}Port`, impl: `${handler}Impl` };
}

/** The gates the plan lists, across its steps. */
export function hatchGates(hatch: HandlerHatch): HatchGateIR[] {
  return hatch.steps.flatMap((s) => (s.kind === "gates" ? [...s.gates] : []));
}

/** The fields of the request the body receives: the record's, or the
 *  parameters'. */
function requestFields(
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
): readonly { name: string; type: TypeIR }[] {
  if (hatch.request.kind === "record") {
    return requestRecordFor(hatch.request.param.type, ctx)?.fields ?? [];
  }
  return hatch.request.params;
}

/** One `var = Map.get(params, "wireName")` binding a gate reads. */
export interface HatchLocal {
  readonly key: string;
  readonly var: string;
}

export interface HatchWrapperEnv {
  readonly appModule: string;
  /** The context the gate expressions resolve names through. */
  readonly renderCtx: RenderCtx;
  /** The request fields a gate reads, bound off the string-keyed params. */
  readonly locals: readonly HatchLocal[];
}

const indent = (ls: readonly string[], by = "  "): string[] =>
  ls.map((l) => (l === "" ? l : `${by}${l}`));

/** The body of `run`, at function-body indent (4): the request, then the gates,
 *  the unit of work and the events around the call.  `params` and, when the
 *  plan says the caller is on `ctx`, `current_user` are in scope. */
export function renderHatchWrapper(
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  env: HatchWrapperEnv,
): string[] {
  const contextModule = `${env.appModule}.${N.type(ctx.name)}`;
  const clauses: string[] = [];
  let holdsTransaction = false;
  let dispatchesEvents = false;
  for (const step of hatch.steps) {
    switch (step.kind) {
      case "gates": {
        if (step.gates.length === 0) break;
        const lines = lowerStatements([...step.gates], contextModule, env.renderCtx, ctx, {
          ownResult: true,
        });
        clauses.push(...lines.filter((l) => l.kind === "with-clause").map((l) => l.text));
        break;
      }
      case "unit-of-work":
        holdsTransaction = step.transaction.holdsTransaction;
        break;
      case "call":
        // The body is called inside the scopes the other steps open, below.
        break;
      case "commit":
        // The transaction commits when its function returns; the answer below
        // turns a declared error into a rollback, which keeps nothing.
        break;
      case "events":
        // A context that declares no event has nothing `ctx.emit` could raise.
        dispatchesEvents = hatch.ctx.events.length > 0;
        break;
      default: {
        const unreachable: never = step;
        return unreachable;
      }
    }
  }
  // The steps nest inside-out: the call, then the transaction it commits, then
  // the post-commit scope that dispatches the events once the commit returned.
  let unit = callLines(hatch, ctx, env, holdsTransaction);
  if (holdsTransaction) {
    unit = [`${env.appModule}.Repo.transaction(fn ->`, ...indent(unit), "end)"];
  }
  if (dispatchesEvents) {
    unit = [
      `${platformModule(env.appModule, "PostCommit")}.transaction(fn ->`,
      ...indent(unit),
      "end)",
    ];
  }
  const gated =
    clauses.length === 0
      ? unit
      : [
          ...clauses.map(
            (c, i) => `${i === 0 ? "with " : "     "}${c}${i < clauses.length - 1 ? "," : " do"}`,
          ),
          ...indent(unit),
          "end",
        ];
  return indent([...requestLines(hatch, ctx, env), ...gated], "    ");
}

/** The locals a gate reads, and the request the body receives. */
function requestLines(
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  env: HatchWrapperEnv,
): string[] {
  const fields = requestFields(hatch, ctx);
  return [
    ...env.locals.map((l) => `${l.var} = Map.get(params, ${JSON.stringify(l.key)})`),
    ...(fields.length === 0
      ? ["request = %{}"]
      : [
          "request = %{",
          ...fields.map(
            (f, i) =>
              `  ${N.prop(f.name)}: Map.get(params, ${JSON.stringify(f.name)})${i < fields.length - 1 ? "," : ""}`,
          ),
          "}",
        ]),
    "",
  ];
}

/** The context value, the log event and the span around the call.  Inside a
 *  transaction the body's answer is turned into the transaction's: a value
 *  commits, a declared error rolls back. */
function callLines(
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  env: HatchWrapperEnv,
  inTransaction: boolean,
): string[] {
  const owner = JSON.stringify(hatch.owner);
  const repositories = hatch.ctx.repositories
    .map((r) => `${N.prop(r.repoName)}: ${repositoryModule(env.appModule, ctx.name, r.aggName)}`)
    .join(", ");
  const span = [
    `OpenTelemetry.Tracer.with_span ${owner} do`,
    "  handler_impl().handle(request, ctx)",
    "end",
  ];
  return [
    "ctx = %{",
    `  repositories: %{${repositories}},`,
    `  emit: &${platformModule(env.appModule, "PostCommit")}.broadcast/1${hatch.ctx.principal ? "," : ""}`,
    ...(hatch.ctx.principal ? ["  current_user: current_user"] : []),
    "}",
    "",
    renderPhoenixLogCall("externHandlerInvoked", [{ name: "handler", valueExpr: owner }]),
    ...(inTransaction
      ? [
          "result =",
          ...indent(span),
          "",
          "case result do",
          "  {:ok, value} -> value",
          `  {:error, reason} -> ${env.appModule}.Repo.rollback(reason)`,
          "end",
        ]
      : span),
  ];
}

/** The module a repository's functions live in: the aggregate's repository
 *  under the owning context. */
function repositoryModule(appModule: string, contextName: string, aggName: string): string {
  return `${appModule}.${N.type(contextName)}.${N.type(aggName)}Repository`;
}

/** The `run` module: the wrapper's entry, the user-impl lookup and the
 *  `require`s the log event and the span need. */
export function renderHatchHandlerModule(
  h: Handler,
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  kindLabel: "Command handler" | "Query handler",
  env: HatchWrapperEnv,
): string {
  const mods = hatchModules(env.appModule, ctx, h);
  const appAtom = env.appModule.replace(/([A-Z])/g, (_, c, i) => (i ? "_" : "") + c.toLowerCase());
  const head = hatch.ctx.principal
    ? `  @spec run(map(), term()) :: {:ok, term()} | {:error, term()}
  def run(params, current_user \\\\ nil) when is_map(params) do`
    : `  @spec run(map()) :: {:ok, term()} | {:error, term()}
  def run(params) when is_map(params) do`;
  return `# Auto-generated.
defmodule ${mods.handler} do
  @moduledoc """
  ${kindLabel} \`${h.name}\` — plain Elixir (application layer, extern).

  This handler is \`extern\`: the generated \`run\` checks the gates, opens the
  unit of work, calls the hand-written body as \`handle(request, ctx)\`
  (\`${mods.port}\`), commits, and then dispatches the events \`ctx.emit\` raised.
  The body is the scaffold-once, user-owned \`${mods.impl}\` (yours —
  regeneration never overwrites it).  Override the implementation via config if
  needed:

      config :${appAtom}, ${mods.handler}, MyApp.SomeOtherImpl
  """

  require Logger
  require OpenTelemetry.Tracer

${head}
${renderHatchWrapper(hatch, ctx, env).join("\n")}
  end

  defp handler_impl, do: Application.get_env(:${appAtom}, __MODULE__, ${mods.impl})
end
`;
}

/** The generated behaviour the hand-written module implements: the request, the
 *  context and the answer of the one callback. */
export function renderHatchPortModule(
  h: Handler,
  hatch: HandlerHatch,
  ctx: EnrichedBoundedContextIR,
  appModule: string,
): string {
  const mods = hatchModules(appModule, ctx, h);
  const events = hatch.ctx.events.map(
    (e) => `%${appModule}.${areaNamespace(N.type(ctx.name), "events")}.${N.type(e)}{}`,
  );
  const fields = requestFields(hatch, ctx);
  const repos = hatch.ctx.repositories.map((r) => `${N.prop(r.repoName)}: module()`);
  const ctxFields = [
    `repositories: %{${repos.join(", ")}}`,
    `emit: (${events.length > 0 ? "event()" : "none()"} -> :ok)`,
    ...(hatch.ctx.principal ? ["current_user: term()"] : []),
  ];
  return `# Auto-generated.
defmodule ${mods.port} do
  @moduledoc """
  The port of the hand-written ${hatch.role} handler \`${h.name}\`: its one
  callback takes the request and the context, and answers \`{:ok, result}\` or
  \`{:error, reason}\` (an error rolls the unit of work back).

  \`ctx.repositories\` are the context's repositories, called inside the
  handler's unit of work${hatch.role === "command" ? "" : " (a query holds none)"}; \`ctx.emit.(event)\` raises one of the
  context's events, dispatched once the unit of work has committed${hatch.ctx.principal ? "; `ctx.current_user` is the caller" : ""}.
  """

${events.length > 0 ? `  @type event :: ${events.join(" | ")}\n` : ""}  @type request :: %{${fields.map((f) => `${N.prop(f.name)}: term()`).join(", ")}}
  @type ctx :: %{${ctxFields.join(", ")}}

  @callback handle(request(), ctx()) :: {:ok, term()} | {:error, term()}
end
`;
}
