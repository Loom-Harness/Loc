// The generated wrapper around a hand-written (`extern`) command / query
// handler, rendered from the plan fact `handlerHatch` (D-HATCH-CONTRACT).
//
// The plan decides the steps, the request the body receives and the context
// surface it reaches; this file only spells them in Hono / TypeScript: the
// `requires` gates through the workflow statement target the bodied handlers
// use, the unit of work through the same transaction wrapper and deferred
// event dispatcher, and the call as `(request, ctx)` inside a log event and a
// span named by the hatch's owner key.

import { refType, tsNamed, tsNamespace } from "../../../generator/_imports/ts.js";
import { renderHonoStoreLogCall } from "../../../generator/_obs/render-hono.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../generator/_workflow/stmt-target.js";
import {
  authModule,
  barrel,
  repositoryModule,
  resourceModule,
} from "../../../generator/typescript/layout.js";
import { renderTsType } from "../../../generator/typescript/render-expr.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { bodyGatePlan } from "../../../ir/plan/gate-ladder.js";
import type { HandlerHatch } from "../../../ir/plan/handler-hatch.js";
import { byIdLoadScope } from "../../../ir/plan/load-scope.js";
import type {
  BoundedContextIR,
  CommandHandlerIR,
  QueryHandlerIR,
} from "../../../ir/types/loom-ir.js";
import type { EntryResult } from "../../../ir/util/entry-result.js";
import { requestRecordFor } from "../../../ir/util/handler-contracts.js";
import { txWrapperCall } from "./routes-builder.js";
import { entryErrorAnswer, honoWorkflowStmtTarget } from "./workflow-builder.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The context interface the user's impl module declares next to its stub. */
export const hatchCtxName = (h: Handler): string => `${h.name}Ctx`;

export interface HatchWrapperEnv {
  /** The user's impl function (`placeOrderImpl`). */
  readonly implFn: string;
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
  /** Rewrites `__result` from what the hand-written body returned into the
   *  response body: an aggregate leaves as its (masked) wire projection, never
   *  as the domain object. */
  readonly project?: (v: string) => string[];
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
  let declaredErrors: readonly string[] = [];
  for (const step of hatch.steps) {
    switch (step.kind) {
      case "gates": {
        if (step.gates.length === 0) break;
        const target = honoWorkflowStmtTarget(
          ctx,
          bodyGatePlan(step.gates, ctx, "request"),
          new Map(env.paramExprs),
          byIdLoadScope(hatch.role === "query" ? "query-handler" : "command-handler"),
        );
        out.push(...renderWorkflowStmtChunks(step.gates, target, "    ").flat());
        break;
      }
      case "unit-of-work": {
        inTx = step.transaction.holdsTransaction;
        out.push(`    const workflowEvents: Events.DomainEvent[] = [];`);
        if (inTx) out.push(`    const __deferred = deferredDispatcher(events);`);
        break;
      }
      case "call": {
        declaredErrors = step.declaredErrors;
        const failing = declaredErrors.length > 0;
        if (failing) out.push(`    let __result!: Awaited<ReturnType<typeof ${env.implFn}>>;`);
        else if (env.hasReturn)
          out.push(`    let __result!: Awaited<ReturnType<typeof ${env.implFn}>>;`);
        if (inTx && failing) {
          // A declared error keeps nothing: the transaction is abandoned with
          // a sentinel the wrapper catches, so the body's writes roll back.
          out.push(`    const __rollback = new Error("expected failure");`);
          out.push(`    try {`);
          out.push(`      await ${txWrapperCall(env.usingMikro)}`);
          out.push(...callLines(hatch, env, "        ", "tx", "__deferred"));
          out.push(`        if (${errorTest(declaredErrors)}) throw __rollback;`);
          out.push(`      });`);
          out.push(`    } catch (err) {`);
          out.push(`      if (err !== __rollback) throw err;`);
          out.push(`    }`);
        } else if (inTx) {
          out.push(`    await ${txWrapperCall(env.usingMikro)}`);
          out.push(...callLines(hatch, env, "      ", "tx", "__deferred"));
          out.push(`    });`);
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
  if (env.hasReturn && env.project) out.push(...env.project("__result"));
  if (declaredErrors.length > 0) {
    // A dispatch entry hands the success back to the route, which answers it.
    if (env.errorAnswer === "dispatch" || !env.successAnswer) {
      out.push(
        `    return ${T.answer}(httpCtx, ${env.project ? "__projected" : "__result"}, 200); //@extern-dispatch`,
      );
    } else out.push(...env.successAnswer(env.project ? "__projected" : "__result"));
  } else if (!env.hasReturn) out.push(`    return httpCtx.body(null, ${env.success.status});`);
  else if (env.success.idObject)
    out.push(
      `    return ${T.answer}(httpCtx, ${T.wireId}(__result), ${env.success.status}); //@extern-id`,
    );
  else
    out.push(
      `    return ${T.answer}(httpCtx, ${env.project ? "__projected" : "__result"}, ${env.success.status}); //@extern`,
    );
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
      `${DOMAIN_NAMES.ts.stem(r.repoName)}: new ${r.aggName}Repository(${handle}, ${dispatcher})`,
  );
  const call = [
    `${pad}  ${env.hasReturn ? "__result = " : ""}await ${env.implFn}(${requestExpr(hatch, env)}, {`,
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
    `${pad}  });`,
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

/** The `<Handler>Ctx` interface the stub declares, and the type the request
 *  takes; the names they reference import through their symbols. */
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
  // A payload has no domain class on this backend: a payload a request field
  // names is declared here as the plain object shape the route builds, so the
  // impl file compiles standing alone.  A payload cannot name another payload
  // as a field, so one level is all there is.
  const payloadDecls = (ctx.payloads ?? [])
    .filter((pl) => !pl.variants && new RegExp(`\\b${pl.name}\\b`).test(requestType))
    .map(
      (pl) =>
        `export interface ${pl.name} { ${pl.fields.map((f) => `${f.name}: ${renderTsType(f.type)}`).join("; ")} }`,
    );
  return {
    decl: payloadDecls.length > 0 ? `${payloadDecls.join("\n")}\n\n${decl}` : decl,
    requestType,
  };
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
