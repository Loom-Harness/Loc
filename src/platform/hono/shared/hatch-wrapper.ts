// The generated wrapper around a hand-written (`extern`) command / query
// handler, rendered from the plan fact `handlerHatch` (D-HATCH-CONTRACT).
//
// The plan decides the steps, the request the body receives and the context
// surface it reaches; this file only spells them in Hono / TypeScript: the
// `requires` gates through the workflow statement target the bodied handlers
// use, the unit of work through the same transaction wrapper and deferred
// event dispatcher, and the call as `(request, ctx)` inside a log event and a
// span named by the hatch's owner key.  It also spells the types of the body's
// arguments and result, which the generated contract modules declare.

import { CLOSE, OPEN } from "../../../generator/_imports/symbol.js";
import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../generator/_workflow/stmt-target.js";
import {
  aggregateBaseModule,
  aggregateModule,
  authModule,
  barrel,
  contextModules,
  resourceModule,
} from "../../../generator/typescript/layout.js";
import { openOnWork, repositoryRef } from "../../../generator/typescript/open-repository.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import {
  handedRepoRef,
  repoPortRef,
} from "../../../generator/typescript/repository-port-builder.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { widenedReadsOf } from "../../../ir/plan/cross-tenant-writes.js";
import { bodyRaisedFilePaths } from "../../../ir/plan/file-columns.js";
import { bodyGatePlan } from "../../../ir/plan/gate-ladder.js";
import type { HandlerHatch } from "../../../ir/plan/handler-hatch.js";
import { byIdLoadScope } from "../../../ir/plan/load-scope.js";
import { queryMethodName } from "../../../ir/plan/query-method.js";
import type {
  BoundedContextIR,
  CommandHandlerIR,
  QueryHandlerIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import type { EntryResult } from "../../../ir/util/entry-result.js";
import { requestRecordFor } from "../../../ir/util/handler-contracts.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { gateActs } from "./body-acts.js";
import {
  closeTransaction,
  inTransaction,
  type OpenedAt,
  openTransaction,
  raiseCollected,
  sentHandlerLevel,
  WORK,
} from "./body-frame.js";
import { refusalAnswers } from "./handler-answer.js";
import { hatchResultTs } from "./hatch-result.js";
import { honoWorkflowStmtTarget } from "./workflow-builder.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The types a handler's contract module declares for its hand-written body. */
export const hatchCtxName = (h: Handler): string => `${h.name}Ctx`;
export const hatchRequestName = (h: Handler): string => `${h.name}Request`;
export const hatchResultName = (h: Handler): string => `${h.name}Result`;

/** The serialized `__result`, and the lines ahead of it. */
export interface HatchAnswer {
  readonly pre: readonly string[];
  readonly value: string;
  /** The one answer serialized before the commit: a recorded one, so that its entries
   *  commit or roll back with the command.  What stands ahead of the transaction, and
   *  its last statements. */
  readonly inTx?: { readonly before: readonly string[]; readonly last: readonly string[] };
}

export interface HatchWrapperEnv {
  readonly handler: Handler;
  /** The user's impl function (`placeOrderImpl`). */
  readonly implFn: string;
  /** References to the generated `ctx` and request types (the contract
   *  module's), which type what the wrapper hands the body. */
  readonly ctxType: string;
  readonly requestType: string;
  /** Parameter name → the local the route bound it to. */
  readonly paramExprs: ReadonlyMap<string, string>;
  /** The declared result, absent on a handler that returns nothing: the contract
   *  type the body's value has, and the serialized `__result` with the lines
   *  ahead of it. */
  readonly result?: HatchAnswer & {
    readonly type: string;
    /** The declared type as the model writes it, where the body must return a value. */
    readonly promised?: string;
  };
  /** The route's exit for a serialized value, or for no result. */
  readonly exit: (value: string | undefined) => readonly string[];
  /** Who answers: the route itself, or — when the wrapper is a `dispatch<Record>`
   *  entry — the route that called it.  The entry then returns the serialized
   *  result, and a declared error as the body returned it. */
  readonly errorAnswer?: "route" | "dispatch";
  /** The `rateLimited` count, taken once the gates have passed. */
  readonly count?: string;
}

/** The wrapper's statements at route-body indent (4), ending with the answer.
 *  `db`, `events`, the request locals and (with a user) `currentUser` are in
 *  scope (the caller exactly when the plan puts it on `ctx`); the route and the `dispatch<Record>` entry both host it. */
export function renderHatchWrapper(
  hatch: HandlerHatch,
  ctx: BoundedContextIR,
  env: HatchWrapperEnv,
): string[] {
  const out: string[] = [];
  let inTx = false;
  let level: OpenedAt;
  // The events the hand-written body raised, their files checked in its unit of work.
  const admits = (pad: string): string[] =>
    hatch.ctx.emit && Object.keys(bodyRaisedFilePaths(ctx)).length > 0
      ? [`${pad}for (const ev of workflowEvents) await ${T.admitEventFiles}(ev, ${WORK});`]
      : [];
  const raised = (pad: string): string[] =>
    hatch.ctx.emit ? [...admits(pad), raiseCollected(pad)] : [];
  for (const step of hatch.steps) {
    switch (step.kind) {
      case "gates": {
        if (step.gates.length === 0) {
          if (env.count) out.push(env.count);
          break;
        }
        const target = honoWorkflowStmtTarget(
          ctx,
          bodyGatePlan(step.gates, ctx, "request"),
          new Map(env.paramExprs),
          byIdLoadScope({ statements: step.gates, savesAtExit: [] }, ctx),
          gateActs(ctx, step.gates),
          "this",
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          gateActs(ctx, step.gates),
        );
        out.push(...renderWorkflowStmtChunks(step.gates, target, "    ").flat());
        if (env.count) out.push(env.count);
        break;
      }
      case "unit-of-work": {
        inTx = step.transaction.holdsTransaction;
        level = sentHandlerLevel(env.handler, step.transaction.level);
        if (hatch.ctx.emit) out.push(`    const workflowEvents: ${TT.Events}.DomainEvent[] = [];`);
        break;
      }
      case "call": {
        const { declaredErrors } = step;
        const failing = declaredErrors.length > 0;
        // `!`: assigned in a callback TypeScript's flow analysis cannot see into.
        if (env.result) out.push(`    let __result!: ${env.result.type};`);
        if (env.result?.inTx) out.push(...env.result.inTx.before);
        const recorded = (pad: string): string[] =>
          (env.result?.inTx?.last ?? []).map((l) => `${pad}${l}`);
        if (inTx && failing) {
          // A declared error keeps nothing: the transaction is abandoned with
          // a sentinel the wrapper catches, so the body's writes roll back.
          out.push(`    const __rollback = new Error("expected failure");`);
          out.push(`    try {`);
          // A savepoint of its own: the sentinel is caught below.
          out.push(
            openTransaction("      ", "", "transaction"),
            ...inTransaction({
              pad: "      ",
              body: [
                ...callLines(hatch, ctx, env, "        "),
                `        if (${errorTest(declaredErrors)}) throw __rollback;`,
                ...recorded("        "),
                ...raised("        "),
              ],
              level: undefined,
              how: "calling",
            }).map((l) => (l === "" ? l : `  ${l}`)),
            closeTransaction("      ", level),
          );
          out.push(`    } catch (err) {`);
          out.push(`      if (err !== __rollback) throw err;`);
          out.push(`    }`);
        } else if (inTx) {
          const body = [
            ...callLines(hatch, ctx, env, "      "),
            ...recorded("      "),
            ...raised("      "),
          ];
          out.push(...inTransaction({ pad: "    ", body, level, how: "calling" }));
        } else {
          out.push(...callLines(hatch, ctx, env, "    "));
        }
        // Nothing was committed or announced for a declared error; answer it.
        if (failing) {
          if (env.errorAnswer === "dispatch") {
            out.push(`    if (${errorTest(declaredErrors)}) return __result;`);
          } else {
            out.push(...refusalAnswers(failureArms(declaredErrors), ctx, "__result"));
          }
        }
        break;
      }
      // Raised in the transaction, the events go out as it commits.
      case "commit":
        break;
      case "events": {
        if (!inTx) out.push(...raised("    "));
        break;
      }
      default: {
        const unreachable: never = step;
        return unreachable;
      }
    }
  }
  if (env.result) out.push(...env.result.pre);
  if (env.errorAnswer !== "dispatch") out.push(...env.exit(env.result?.value));
  // A dispatch entry hands the result back to the route, which answers it.
  else if (env.result) out.push(`    return ${env.result.value};`);
  return out;
}

/** The test that the tagged result is one of the declared errors. */
function errorTest(tags: readonly string[]): string {
  return tags.map((t) => `__result.type === ${JSON.stringify(t)}`).join(" || ");
}

/** The declared errors of the hatch's `T or E` result (its call step's). */
export function hatchDeclaredErrors(hatch: HandlerHatch): readonly string[] {
  for (const step of hatch.steps) if (step.kind === "call") return step.declaredErrors;
  return [];
}

/** The declared errors as the entry-result arms `refusalAnswers` answers. */
export function failureArms(tags: readonly string[]): EntryResult {
  return { arms: tags.map((tag) => ({ kind: "error", tag, name: tag })), leaves: [] };
}

/** The hand-written body's first argument: the request record local, or the
 *  parameters as one object keyed by name. */
function requestExpr(hatch: HandlerHatch, env: HatchWrapperEnv): string {
  const local = (name: string): string => env.paramExprs.get(name) ?? DOMAIN_NAMES.ts.binding(name);
  if (hatch.request.kind === "record") return local(hatch.request.param.name);
  const fields = hatch.request.params.map((p) =>
    local(p.name) === p.name ? p.name : `${p.name}: ${local(p.name)}`,
  );
  return fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`;
}

/** The refusal of a body that returned nothing where its result is `promised`: `!` or
 *  a cast gets one past the compiler.  It stands inside the unit of work, which
 *  rolls back. */
function nothingReturned(hatch: HandlerHatch, promised: string, pad: string): string[] {
  const [context = "", handler = ""] = hatch.owner.split(".");
  const cause = `it returned nothing where \`${promised}\` is promised; answer 404 by throwing AggregateNotFoundError, or declare the result optional`;
  return [
    `${pad}if (__result == null) throw new ${T.ExternHandlerError}(${[handler, context, cause].map((x) => JSON.stringify(x)).join(", ")});`,
  ];
}

/** The log event, the span and the call, at `pad`. */
function callLines(
  hatch: HandlerHatch,
  ctx: BoundedContextIR,
  env: HatchWrapperEnv,
  pad: string,
): string[] {
  const owner = JSON.stringify(hatch.owner);
  const repos = hatch.ctx.repositories.map((r) => {
    const opened = openOnWork(repositoryRef(r.aggName), WORK);
    const { finds, retrievals } = widenedReadsOf(ctx, r.aggName);
    const widened = [...finds, ...retrievals.map((name) => queryMethodName(ctx, name))];
    const held =
      widened.length === 0
        ? opened
        : `${T.widenedFirst}(${WORK}, ${opened}, ${JSON.stringify(widened)})`;
    return `${DOMAIN_NAMES.ts.stem(r.repoName)}: ${held}`;
  });
  // Typed locals rather than literals in the call: a body that declares its
  // own, narrower type for either argument still accepts a member the model
  // has added since (TypeScript rejects an excess property only on a literal).
  const byParams = hatch.request.kind === "params";
  const call = [
    ...(byParams
      ? [`${pad}  const __request: ${env.requestType} = ${requestExpr(hatch, env)};`]
      : []),
    `${pad}  const __ctx: ${env.ctxType} = {`,
    ...(hatch.role === "command" ? [`${pad}    work: ${T.handOn}(${WORK}),`] : []),
    `${pad}    repositories: { ${repos.join(", ")} },`,
    ...(hatch.ctx.emit
      ? [
          `${pad}    emit: (event) => {`,
          `${pad}      ${T.mayRaiseOn}(${WORK});`,
          `${pad}      workflowEvents.push(event);`,
          `${pad}    },`,
        ]
      : []),
    ...(hatch.ctx.principal ? [`${pad}    currentUser: ${WORK}.caller.user,`] : []),
    ...(hatch.ctx.ports.length > 0
      ? [
          `${pad}    ports: ${T.portCalls}.${hatch.owner.split(".")[0]},`,
          `${pad}    idempotencyKey: ${T.currentKeyBase}(),`,
        ]
      : []),
    `${pad}  };`,
    `${pad}  ${env.result ? "__result = " : ""}await ${env.implFn}(${byParams ? "__request" : requestExpr(hatch, env)}, __ctx);`,
    ...(env.result?.promised ? nothingReturned(hatch, env.result.promised, `${pad}  `) : []),
  ];
  return [
    `${pad}${renderHonoStoreLogCall("externHandlerInvoked", `handler: ${owner}`, T.requestLog)}`,
    `${pad}const __span = ${T.tracer}.startSpan(${owner});`,
    `${pad}try {`,
    ...call,
    `${pad}  __span.setStatus({ code: ${T.SpanStatusCode}.OK });`,
    `${pad}} catch (err) {`,
    `${pad}  __span.setStatus({ code: ${T.SpanStatusCode}.ERROR });`,
    `${pad}  throw err;`,
    `${pad}} finally {`,
    `${pad}  __span.end();`,
    `${pad}}`,
  ];
}

/** The `<Handler>Ctx` interface the contract module declares, and the type
 *  the request takes.  The repositories, events and ports import through their
 *  symbols; the request's model types are spelled bare (`spellModelTypes`). */
export function renderHatchContract(
  h: Handler,
  hatch: HandlerHatch,
  ctx: BoundedContextIR,
): { decl: string; requestType: string } {
  const hasUser = hatch.ctx.principal;
  // As a generated body holds them: a command stores what a gated function returned.  A
  // query reads, opens no transaction and raises no events, so it has no `work` to act with.
  const acts = hatch.role === "command";
  const repository = acts ? handedRepoRef : repoPortRef;
  const repos = hatch.ctx.repositories.map(
    (r) => `${DOMAIN_NAMES.ts.stem(r.repoName)}: ${repository(r.aggName)}`,
  );
  const decl = [
    ...(acts
      ? [
          "/** What the hand-written body reaches: `work`, to pass to the functions of the",
          " *  `<aggregate>.gates.ts` modules (`newOrder(ctx.work, …)`), this context's",
        ]
      : ["/** What the hand-written body reaches: this context's"]),
    ` *  repositories (${acts ? "inside the handler's unit of work" : "their reads"})${hatch.ctx.emit ? ", `emit` for its events" : ""}${hasUser ? ", the caller" : ""}${hatch.ctx.ports.length > 0 ? ", its ports and the effect key" : ""}. */`,
    `export interface ${hatchCtxName(h)} {`,
    ...(acts
      ? [`  work: ${TT.HandedWork}<${refType(tsNamed(authModule("callers"), "StoreCaller"))}>;`]
      : []),
    repos.length > 0
      ? `  repositories: { ${repos.join("; ")} };`
      : `  repositories: Record<string, never>;`,
    ...(hatch.ctx.emit ? [`  emit(event: ${TT.Events}.DomainEvent): void;`] : []),
    ...(hasUser ? [`  currentUser?: ${refType(tsNamed(authModule("user-types"), "User"))};`] : []),
    ...portLines(hatch, ctx),
    `}`,
  ].join("\n");
  let requestType: string;
  if (hatch.request.kind === "record") {
    const rec = requestRecordFor(hatch.request.param.type, ctx);
    const fields = [...(rec?.fields ?? []), ...hatch.request.controls].map(
      (f) => `${f.name}: ${renderTsType(f.type)}`,
    );
    requestType = `{ ${fields.join("; ")} }`;
  } else {
    const fields = hatch.request.params.map((p) => `${p.name}: ${renderTsType(p.type)}`);
    requestType = fields.length === 0 ? "Record<string, never>" : `{ ${fields.join("; ")} }`;
  }
  return { decl, requestType };
}

/** The records of `ctx` that have no domain class on this backend (a payload-
 *  family record, a named union, a projection row), by name, each with its
 *  declaration as `<context>/record-types.ts` writes it. */
export function recordDecls(ctx: BoundedContextIR): Map<string, string> {
  const decls = new Map<string, string>();
  const shape = (name: string, fields: readonly { name: string; type: TypeIR }[]): string =>
    fields.length === 0
      ? `export type ${name} = Record<string, unknown>;`
      : `export interface ${name} { ${fields.map((f) => `${f.name}: ${renderTsType(f.type)}`).join("; ")} }`;
  for (const pl of ctx.payloads ?? []) {
    decls.set(
      pl.name,
      pl.variants
        ? `export type ${pl.name} = ${hatchResultTs({ kind: "union", variants: pl.variants }, ctx)};`
        : shape(pl.name, pl.fields),
    );
  }
  for (const p of ctx.projections) decls.set(p.name, shape(p.name, p.stateFields));
  return decls;
}

/** The module declaring each model type a contract may spell, by type name. */
export function modelTypeModules(ctx: BoundedContextIR): Map<string, string> {
  const modules = new Map<string, string>();
  for (const name of recordDecls(ctx).keys())
    modules.set(name, contextModules(ctx.name).recordTypes);
  for (const e of ctx.events) modules.set(e.name, barrel("events"));
  for (const d of [...valueObjectPool(ctx), ...enumPool(ctx)])
    modules.set(d.name, barrel("value-objects"));
  for (const a of ctx.aggregates) {
    modules.set(a.name, aggregateModule(a.name));
    // A part is declared in its root's module: the generated base of an
    // `extern` root.
    const home = a.operations.some((o) => o.extern)
      ? aggregateBaseModule(a.name)
      : aggregateModule(a.name);
    for (const p of a.parts) modules.set(p.name, home);
  }
  return modules;
}

/** `text` with every model type name in type position spelled through its
 *  symbol, so the module's imports derive from what it names.  String literals
 *  (a union's tags), import markers and member names are left alone. */
export function spellModelTypes(text: string, modules: ReadonlyMap<string, string>): string {
  if (modules.size === 0) return text;
  const skip = `"(?:\\\\.|[^"\\\\])*"|${OPEN}[^${CLOSE}]*${CLOSE}`;
  const names = [...modules.keys()].join("|");
  return text.replace(
    new RegExp(`(${skip})|(?<![.\\w$])(${names})(?![\\w$]|\\??:)`, "g"),
    (whole, skipped: string | undefined, name: string) =>
      skipped === undefined ? refType(tsNamed(modules.get(name)!, name)) : whole,
  );
}

/** The contract's `ports` (each operation without its trailing effect options,
 *  which the wrapper supplies) and `idempotencyKey`, for a context with ports. */
function portLines(hatch: HandlerHatch, ctx: BoundedContextIR): string[] {
  if (hatch.ctx.ports.length === 0) return [];
  const module = resourceModule("ports");
  const calls = hatch.ctx.ports.map(
    (port) => `${port}: ${TT.PortCallsOf}<${refType(tsNamed(module, `${ctx.name}$${port}`))}>`,
  );
  return [
    `  ports: { ${calls.join("; ")} };`,
    `  /** The base of this execution's effect keys. */`,
    `  idempotencyKey: string;`,
  ];
}
