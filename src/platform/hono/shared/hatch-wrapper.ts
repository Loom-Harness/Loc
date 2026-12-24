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
import { refType, tsNamed, tsNamespace } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../generator/_workflow/stmt-target.js";
import {
  aggregateBaseModule,
  aggregateModule,
  authModule,
  barrel,
  contextModules,
  repositoryModule,
  resourceModule,
} from "../../../generator/typescript/layout.js";
import { openRepository } from "../../../generator/typescript/open-repository.js";
import type { ReadsOn } from "../../../generator/typescript/read-record.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { bodyGatePlan } from "../../../ir/plan/gate-ladder.js";
import type { HandlerHatch } from "../../../ir/plan/handler-hatch.js";
import { byIdLoadScope } from "../../../ir/plan/load-scope.js";
import type {
  BoundedContextIR,
  CommandHandlerIR,
  QueryHandlerIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import type { EntryResult } from "../../../ir/util/entry-result.js";
import { requestRecordFor } from "../../../ir/util/handler-contracts.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { txWrapperCall } from "./routes-builder.js";
import { entryErrorAnswer, honoWorkflowStmtTarget, transactionOpts } from "./workflow-builder.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The types a handler's contract module declares for its hand-written body. */
export const hatchCtxName = (h: Handler): string => `${h.name}Ctx`;
export const hatchRequestName = (h: Handler): string => `${h.name}Request`;
export const hatchResultName = (h: Handler): string => `${h.name}Result`;

export interface HatchWrapperEnv {
  /** The user's impl function (`placeOrderImpl`). */
  readonly implFn: string;
  /** References to the generated `ctx` and request types (the contract
   *  module's), which type what the wrapper hands the body. */
  readonly ctxType: string;
  readonly requestType: string;
  /** Parameter name → the local the route bound it to. */
  readonly paramExprs: ReadonlyMap<string, string>;
  /** Whether the handler declares a return type (the call's value is answered). */
  readonly hasReturn: boolean;
  readonly usingMikro: boolean;
  /** The route's success answer (`routeSuccess`): its status, and whether an
   *  `X id` result is answered as `{ id }`. */
  readonly success: { readonly status: number; readonly idObject: boolean };
  /** Who answers a declared error: the route itself (problem+json at the
   *  error's status), or — when the wrapper is a `dispatch<Record>` entry — the
   *  route that called it, so the entry returns the tagged error value.
   *  Defaults to the route. */
  readonly errorAnswer?: "route" | "dispatch";
  /** A `T or E` result's 200 answer for its success variants (the money /
   *  datetime re-encoding the bodied handler's answer runs). */
  readonly successAnswer?: (v: string) => string[];
  /** The `rateLimited` count, taken once the gates have passed. */
  readonly count?: string;
  /** Rewrites `__result` from what the hand-written body returned into the
   *  response body: an aggregate leaves as its (masked) wire projection, never
   *  as the domain object.  One that records the rows it answers runs in the
   *  body's transaction, so a record that fails keeps nothing. */
  readonly project?: {
    readonly lines: (v: string, on: ReadsOn) => string[];
    readonly records: boolean;
  };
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
  const { project } = env;
  /** The projection, inside the transaction when it records. */
  const projectedInTx = (pad: string): string[] =>
    env.hasReturn && project?.records
      ? project.lines("__result", "transaction").map((l) => `${pad}${l}`)
      : [];
  let txOpts = "";
  let declaredErrors: readonly string[] = [];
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
          "db",
        );
        out.push(...renderWorkflowStmtChunks(step.gates, target, "    ").flat());
        if (env.count) out.push(env.count);
        break;
      }
      case "unit-of-work": {
        inTx = step.transaction.holdsTransaction;
        txOpts = transactionOpts(step.transaction.level, env.usingMikro);
        out.push(`    const workflowEvents: Events.DomainEvent[] = [];`);
        if (inTx) out.push(`    const __deferred = deferredDispatcher(events);`);
        break;
      }
      case "call": {
        declaredErrors = step.declaredErrors;
        const failing = declaredErrors.length > 0;
        if (failing) out.push(`    let __result!: { type: string } & Record<string, unknown>;`);
        else if (env.hasReturn) out.push(`    let __result: unknown;`);
        if (inTx && failing) {
          // A declared error keeps nothing: the transaction is abandoned with
          // a sentinel the wrapper catches, so the body's writes roll back.
          out.push(`    const __rollback = new Error("expected failure");`);
          out.push(`    try {`);
          out.push(`      await ${txWrapperCall(env.usingMikro)}`);
          out.push(...callLines(hatch, env, "        ", "tx", "__deferred"));
          out.push(`        if (${errorTest(declaredErrors)}) throw __rollback;`);
          out.push(...projectedInTx("    "));
          out.push(`      }${txOpts});`);
          out.push(`    } catch (err) {`);
          out.push(`      if (err !== __rollback) throw err;`);
          out.push(`    }`);
        } else if (inTx) {
          out.push(`    await ${txWrapperCall(env.usingMikro)}`);
          out.push(...callLines(hatch, env, "      ", "tx", "__deferred"));
          out.push(...projectedInTx("  "));
          out.push(`    }${txOpts});`);
        } else {
          out.push(...callLines(hatch, env, "    ", "db", "events"));
        }
        // Nothing was committed or announced for a declared error; answer it.
        if (failing) {
          if (env.errorAnswer === "dispatch") {
            out.push(`    if (${errorTest(declaredErrors)}) return __result;`);
          } else {
            out.push(...entryErrorAnswer(failureArms(declaredErrors), ctx, "    ", "__result"));
          }
        }
        break;
      }
      case "commit": {
        // The transaction callback returned: the unit of work has committed,
        // so the aggregate events its repositories buffered are released.
        if (inTx) out.push(`    await __deferred.flush();`);
        break;
      }
      case "events": {
        out.push(`    for (const ev of workflowEvents) await events.dispatch(ev);`);
        break;
      }
      default: {
        const unreachable: never = step;
        return unreachable;
      }
    }
  }
  if (env.hasReturn && project && !(inTx && project.records))
    out.push(...project.lines("__result", "request"));
  if (env.errorAnswer === "dispatch") {
    // A dispatch entry hands the result back to the route, which answers it.
    if (env.hasReturn) out.push(`    return __result;`);
  } else if (declaredErrors.length > 0) {
    if (!env.successAnswer) {
      out.push(`    return __c.json(__result as unknown, 200);`);
    } else out.push(...env.successAnswer("__result"));
  } else if (!env.hasReturn) out.push(`    return __c.body(null, ${env.success.status});`);
  else if (env.success.idObject)
    out.push(`    return __c.json({ id: __result as string }, ${env.success.status});`);
  else out.push(`    return __c.json(__result as unknown, ${env.success.status});`);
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

/** The declared errors as the entry-result arms `entryErrorAnswer` answers. */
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

/** The log event, the span and the call, at `pad`. */
function callLines(
  hatch: HandlerHatch,
  env: HatchWrapperEnv,
  pad: string,
  handle: string,
  dispatcher: string,
): string[] {
  const owner = JSON.stringify(hatch.owner);
  const repos = hatch.ctx.repositories.map(
    (r) =>
      `${DOMAIN_NAMES.ts.stem(r.repoName)}: ${openRepository(`${r.aggName}Repository`, handle, dispatcher)}`,
  );
  // Typed locals rather than literals in the call: a body that declares its
  // own, narrower type for either argument still accepts a member the model
  // has added since (TypeScript rejects an excess property only on a literal).
  const byParams = hatch.request.kind === "params";
  const call = [
    ...(byParams
      ? [`${pad}  const __request: ${env.requestType} = ${requestExpr(hatch, env)};`]
      : []),
    `${pad}  const __ctx: ${env.ctxType} = {`,
    `${pad}    repositories: { ${repos.join(", ")} },`,
    ...(hatch.ctx.emit
      ? [`${pad}    emit: (event) => {`, `${pad}      workflowEvents.push(event);`, `${pad}    },`]
      : []),
    ...(hatch.ctx.principal ? [`${pad}    currentUser,`] : []),
    ...(hatch.ctx.ports.length > 0
      ? [
          `${pad}    ports: ${T.portCalls}.${hatch.owner.split(".")[0]},`,
          `${pad}    idempotencyKey: ${T.currentKeyBase}(),`,
        ]
      : []),
    `${pad}  };`,
    `${pad}  ${env.hasReturn ? "__result = " : ""}await ${env.implFn}(${byParams ? "__request" : requestExpr(hatch, env)}, __ctx);`,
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
  const repos = hatch.ctx.repositories.map(
    (r) =>
      `${DOMAIN_NAMES.ts.stem(r.repoName)}: ${refType(tsNamed(`${repositoryModule(r.aggName)}`, `${r.aggName}Repository`))}`,
  );
  const decl = [
    `/** What the hand-written body reaches: this context's repositories (inside the`,
    ` *  handler's unit of work)${hatch.ctx.emit ? ", `emit` for its events" : ""}${hasUser ? ", the caller" : ""}${hatch.ctx.ports.length > 0 ? ", its ports and the effect key" : ""}. */`,
    `export interface ${hatchCtxName(h)} {`,
    repos.length > 0
      ? `  repositories: { ${repos.join("; ")} };`
      : `  repositories: Record<string, never>;`,
    ...(hatch.ctx.emit
      ? [`  emit(event: ${refType(tsNamespace(barrel("events"), "Events"))}.DomainEvent): void;`]
      : []),
    ...(hasUser ? [`  currentUser?: ${refType(tsNamed(authModule("user-types"), "User"))};`] : []),
    ...portLines(hatch, ctx),
    `}`,
  ].join("\n");
  let requestType: string;
  if (hatch.request.kind === "record") {
    const rec = requestRecordFor(hatch.request.param.type, ctx);
    const fields = (rec?.fields ?? []).map((f) => `${f.name}: ${renderTsType(f.type)}`);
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
        ? `export type ${pl.name} = ${renderTsType({ kind: "union", variants: pl.variants })};`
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
