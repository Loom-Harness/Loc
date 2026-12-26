// The statement half of a route: a handler's body run in the route, or handed to
// its record's `dispatch<Record>` entry.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import { authModule } from "../../../../generator/typescript/layout.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { branchAnswer } from "../../../../ir/plan/branch-answer.js";
import { dispatchedRecord } from "../../../../ir/plan/command-bus.js";
import { crossOrgEmits } from "../../../../ir/plan/cross-org-emit.js";
import { commandHandlerKey } from "../../../../ir/plan/effect-key.js";
import type { HatchHost } from "../../../../ir/plan/handler-hatch.js";
import {
  bodyIsolation,
  byIdLoadScope,
  handlerScope,
  LIVE_SAVES,
  savesOwedAtExit,
} from "../../../../ir/plan/index.js";
import { handlerConcurrency, routeConcurrency } from "../../../../ir/plan/route-concurrency.js";
import type {
  EnrichedBoundedContextIR,
  QueryHandlerIR,
  RouteIR,
} from "../../../../ir/types/loom-ir.js";
import { peelNullable } from "../../../../ir/types/wire-types.js";
import type { EntryResult } from "../../../../ir/util/entry-result.js";
import { routedAbsenceAnswers404 } from "../../../../ir/util/handler-contracts.js";
import { workflowEmits } from "../../../../ir/util/walk.js";
import { writeScopeContext } from "../../../../ir/util/write-scope-guards.js";
import { FIND_ABSENT_DETAIL } from "../../../../util/repository-contract.js";
import { ROW_VERSION_FIELD } from "../../../../util/row-version.js";
import { bodyActs } from "../body-acts.js";
import { requestKeyBase } from "../effect-key-builder.js";
import {
  answerEmptyLine,
  answered,
  answeredId,
  answersMasked,
  refusalAnswers,
} from "../handler-answer.js";
import { handlerAnnouncer } from "../handler-history.js";
import { answeredSend, readsLocal, rowReads, sentLocal } from "../handler-reads.js";
import { answersReferencedDelete } from "../referenced-delete.js";
import { txWrapperCall } from "../routes-builder.js";
import {
  bodySends,
  carriedLetLines,
  collectReposForWorkflow,
  dispatchWorkflowEvents,
  honoWorkflowStmtTarget,
  mergeHandlerReadRepoRepos,
  NO_CROSS_ORG,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  transactionOpts,
} from "../workflow-builder.js";
import type { SentRecord } from "../workflow-send-builder.js";
import {
  CONCURRENCY_CARRIER_TS,
  concurrencyLines,
  countedEntry,
  type DispatchBlock,
  dispatchFunction,
  dispatchRef,
  entryArg,
  entryGatePlan,
  entryHandlerBody,
} from "./dispatch.js";
import type { Materialised } from "./request.js";
import { maskBind } from "./responses.js";
import { type AnsweredBody, answerBody, exitLines, type RouteAnswers } from "./route-answers.js";
import { CURRENT_USER_BIND, type Handler } from "./shared.js";

/** A workflow start: the route builds the record and starts the workflow
 *  through its `dispatch<Record>`, which answers the create's result (or an
 *  error variant, rolled back) for the route to answer. */
export function startBody(at: {
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
  /** The dispatch entry the start runs through, and whether the handler's one
   *  param is the whole record. */
  readonly start: { readonly dispatch: SentRecord; readonly whole: boolean };
  readonly principalAtDoor: boolean;
  readonly answers: RouteAnswers;
}): string[] {
  const { h, ctx, start, principalAtDoor, answers } = at;
  const { er, hasReturn, success } = answers;
  const out: string[] = [];
  const record = start.whole
    ? DOMAIN_NAMES.ts.binding(h.params[0]!.name)
    : `{ ${h.params.map((p) => `${p.name}: ${DOMAIN_NAMES.ts.binding(p.name)}`).join(", ")} }`;
  if (start.dispatch.usesUser && !principalAtDoor) out.push(CURRENT_USER_BIND);
  const fn = ref(tsNamed(start.dispatch.module, start.dispatch.fn));
  const started = `${fn}(db, events, ${record}${start.dispatch.usesUser ? ", currentUser" : ""}${start.dispatch.counted ? ", true" : ""})`;
  // A keyed start takes the request's own key, so a retry repeats its effects.
  const call = start.dispatch.keyed
    ? `${T.runSent}(${requestKeyBase("__c", commandHandlerKey(ctx.name, h.name))}, () => ${started})`
    : started;
  if (er) {
    out.push(
      `    const handlerResult = await ${call};`,
      ...refusalAnswers(er, ctx, "handlerResult"),
      ...exitLines(answers, "handlerResult"),
    );
  } else if (hasReturn) {
    out.push(`    const __result = await ${call};`);
    out.push(
      ...exitLines(answers, success.body === "id-object" ? answeredId("__result") : "__result"),
    );
  } else {
    out.push(`    await ${call};`);
    out.push(answerEmptyLine(success.status));
  }
  return out;
}

/** A DSL-bodied handler's route body and answer. */
export function routeBody(at: {
  readonly route: RouteIR;
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
  readonly usingMikro: boolean;
  readonly emitTrace: boolean;
  /** Whether the route's caller is resolved. */
  readonly hostPrincipal: boolean;
  readonly tenancyHost: HatchHost["sys"] | undefined;
  readonly records: ReadonlyMap<string, SentRecord>;
  readonly materialised: readonly Materialised[];
  readonly paramExprs: Map<string, string>;
  readonly answers: RouteAnswers;
}): AnsweredBody {
  const { route, h, ctx, usingMikro, emitTrace, hostPrincipal, tenancyHost } = at;
  const { records, materialised, paramExprs, answers } = at;
  const { hasReturn, success, ret, er } = answers;
  // The emits of the body that raise their event across tenants.
  const routeCrossOrg = tenancyHost ? crossOrgEmits(tenancyHost, h.statements) : NO_CROSS_ORG;
  // The route's optimistic-concurrency answer (`routeConcurrency`): the client's
  // `If-Match` is read into `__cc` and compared with the loaded row's version
  // right after its load; a read hands the loaded version back through `__cc`
  // for the `ETag` header.  A dispatched body takes `__cc` as a parameter.
  const cc = handlerConcurrency(ctx, h);
  const routeCc = routeConcurrency(route, ctx, h);
  const onlyParam = materialised.length === 1 ? materialised[0] : undefined;
  const dispatchesRecord =
    onlyParam?.kind === "record" &&
    h.params[0]!.type.kind === "entity" &&
    dispatchedRecord(ctx, h.name);
  const carrier: string[] = [];
  if (routeCc || (cc && !dispatchesRecord)) {
    const ifMatch = routeCc?.readsIfMatch ? `{ ifMatch: __c.req.header("if-match") }` : "{}";
    carrier.push(`    const __cc: ${CONCURRENCY_CARRIER_TS} = ${ifMatch};`);
  }
  // Repos constructed inline on the request `db` (matches aggregate/workflow
  // routes).  `getById` throws AggregateNotFoundError → 404 via onError, so a
  // load needs no explicit guard.
  // A handler orchestrates `reading`-tier domain services exactly as a workflow
  // does, so it constructs the read-repo repositories those services take even
  // when its own body never reads them directly, and renders its `return` with
  // the same port resolver.
  const repos = mergeHandlerReadRepoRepos(
    collectReposForWorkflow(h),
    h.statements,
    hasReturn && h.returnValue ? [h.returnValue] : [],
    ctx,
  );
  const handleOf = repoHandles([h.statements], h.params);
  if (er) {
    const failing = failureBody({
      h,
      er,
      ctx,
      paramExprs,
      repos,
      usingMikro,
      cc,
      routeCc,
      hostPrincipal,
      tenancyHost,
      records,
      onlyParam,
      answers,
    });
    return { ...failing, lines: [...carrier, ...failing.lines] };
  }
  // A command handler runs in one transaction (`bodyIsolation`),
  // aggregate events buffered until it commits, so a failure part-way through
  // — a row outside the write scope, a later row's precondition — rolls back
  // the rows it already changed.  The body renders into `out` at the plain
  // indent and is re-indented into the transaction callback below.
  const writeScope = writeScopeContext(h.statements, ctx);
  const role = (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command";
  // A command handler runs in one transaction, so its history rows commit with
  // the change they record.
  const isolation = bodyIsolation(handlerScope(h, role), ctx, tenancyHost);
  const inTx = isolation.holdsTransaction;
  const counted = countedEntry(
    h,
    ctx,
    paramExprs,
    routeCrossOrg,
    hostPrincipal,
    !!dispatchesRecord,
  );
  const head: string[] = [];
  head.push(...counted.lines);
  const out: string[] = [];
  const [handle, dispatcher] = inTx ? ["tx", "__deferred"] : ["db", "events"];
  // An `emit` collects onto `workflowEvents`, dispatched once the body (and,
  // in a transaction, its commit) has succeeded — the workflow route's sink.
  const hasEmit = workflowEmits(h.statements).length > 0;
  if (hasEmit) head.push(`    const workflowEvents: ${TT.Events}.DomainEvent[] = [];`);
  const dispatchEmits = hasEmit ? [dispatchWorkflowEvents("    ", routeCrossOrg.size > 0)] : [];
  // Load → mutate → save body, rendered through the shared Hono workflow stmt
  // target (handlers carry no `this` state, so the default `thisName` is inert).
  const readScope = readScopeOf(ctx, handleOf);
  const versionLines = (pad: string): string[] =>
    cc
      ? concurrencyLines(cc, {
          loaded: DOMAIN_NAMES.ts.binding(cc.loadedVar),
          id: renderExprWithParams(cc.idArg, paramExprs, "this", readScope),
          viaDispatch: !!dispatchesRecord,
          sendsETag: !!routeCc,
          pad,
        })
      : [];
  const acts = bodyActs({
    ctx,
    statements: h.statements,
    saves: h.savesAtExit,
    params: h.params,
    handle: handle,
    events: dispatcher,
    handleOf,
    ...(cc ? { versionCheck: { loadIndex: cc.loadIndex, lines: versionLines } } : {}),
  });
  out.push(...acts.open(repos, "    "));
  const announcer = handlerAnnouncer(ctx, h.statements, { handle: handle, handleOf, acts });
  const answer = branchAnswer(h.statements, h.returnValue);
  const carried = carriedLetLines(answer, ctx, "    ");
  out.push(...carried.head);
  // A sent query answered whole goes out as its dispatch serialized it.
  const sent = success.body === "value" ? answeredSend(h)?.result.name : undefined;
  const reads = rowReads(
    announcer.wrap(
      answersReferencedDelete(
        honoWorkflowStmtTarget(
          ctx,
          entryGatePlan(h, ctx, counted),
          paramExprs,
          byIdLoadScope(h, ctx),
          handle,
          "this",
          writeScope,
          bodySends(
            h.statements,
            { handle, events: dispatcher },
            records,
            undefined,
            sent === undefined ? undefined : { name: sent, read: readsLocal(h, sent) },
          ),
          hostPrincipal,
          routeCrossOrg,
          handleOf,
          undefined,
          answer,
          undefined,
          acts,
        ),
      ),
    ),
    h,
    ctx,
  );
  const chunks = renderWorkflowStmtChunks(h.statements, reads.target, "    ", h.savesAtExit);
  out.push(...announcer.queues("    "));
  chunks.forEach((chunk, i) => {
    if (i < counted.gates) return;
    out.push(...chunk);
    if (i === cc?.loadIndex && !acts.checksVersionInAct) out.push(...versionLines("    "));
  });
  out.push(
    ...announcer.exitSaves(savesOwedAtExit(h.statements, h.savesAtExit, LIVE_SAVES), "    "),
  );
  out.push(...carried.tail);
  const idObject = success.body === "id-object";
  const type = hasReturn ? h.returnType : undefined;
  // The body's value, serialized: what a transaction hands back, a dispatch
  // entry returns and a route answers.
  let value: string | undefined;
  if (type) {
    const v = h.returnValue!;
    const retExpr = reads.answered(v, (e) =>
      renderExprWithParams(e, paramExprs, "this", readScope),
    );
    out.push(
      ...maskBind(
        sent === undefined && answersMasked(type, ctx),
        dispatchesRecord ? "dispatch" : "route",
      ),
    );
    // A `T?` entity return answers its miss as the find-absence 404: bind the
    // value once, refuse null, serialize the binding.
    const absentIs404 = !!ret && routedAbsenceAnswers404(h, ctx);
    if (absentIs404) {
      out.push(`    const __found = ${retExpr};`);
      out.push(
        `    if (__found == null) throw new ${T.AggregateNotFoundError}(${JSON.stringify(FIND_ABSENT_DETAIL)});`,
      );
    }
    if (sent !== undefined) value = sentLocal(DOMAIN_NAMES.ts.binding(sent));
    else if (idObject) value = retExpr;
    else {
      const read = { name: h.name, on: inTx ? "transaction" : "request" } as const;
      const spelled = absentIs404
        ? answered(peelNullable(type), "__found", ctx, read)
        : answered(type, retExpr, ctx, read);
      out.push(...spelled.pre.map((l) => `    ${l}`));
      value = spelled.value;
    }
  }
  if (inTx) {
    if (value !== undefined) out.push(`    return ${value};`);
    head.push(`    const __deferred = ${T.deferredDispatcher}(events);`);
    head.push(
      `    ${value === undefined ? "" : "const __response = "}await ${txWrapperCall(usingMikro)}`,
    );
    for (const l of out) head.push(l === "" ? l : `  ${l}`);
    head.push(`    }${transactionOpts(isolation.level, usingMikro)});`);
    head.push(`    await __deferred.flush();`);
    if (value !== undefined) value = "__response";
  } else {
    head.push(...out);
  }
  head.push(...dispatchEmits);
  const done = answerBody({
    h,
    ctx,
    usingMikro,
    emitTrace,
    answers,
    cc,
    routeCc,
    onlyParam,
    dispatchesRecord: !!dispatchesRecord,
    body: head,
    value,
  });
  return { ...done, lines: [...carrier, ...done.lines] };
}

/** A route's `ETag` from the version its body carried out in `__cc`. */
const ROW_ETAG_LINE = `    __c.header("etag", ${T.versionETag}(__cc.${ROW_VERSION_FIELD}!));`;

/** An expected-failure handler's body (`T or E`): the dispatch entry, or the
 *  route itself, runs it and answers the tagged result; the route answers each
 *  error arm and the success body. */
function failureBody(at: {
  readonly h: Handler;
  readonly er: EntryResult;
  readonly ctx: EnrichedBoundedContextIR;
  readonly paramExprs: Map<string, string>;
  readonly repos: ReturnType<typeof mergeHandlerReadRepoRepos>;
  readonly usingMikro: boolean;
  readonly cc: ReturnType<typeof handlerConcurrency>;
  readonly routeCc: ReturnType<typeof routeConcurrency>;
  readonly hostPrincipal: boolean;
  readonly tenancyHost: HatchHost["sys"] | undefined;
  readonly records: ReadonlyMap<string, SentRecord>;
  readonly onlyParam: Materialised | undefined;
  readonly answers: RouteAnswers;
}): AnsweredBody {
  const { h, er, ctx, paramExprs, repos, usingMikro, cc, routeCc } = at;
  const { hostPrincipal, tenancyHost, records, onlyParam, answers } = at;
  const out: string[] = [];
  let dispatch: DispatchBlock | undefined;
  const recordParam = onlyParam?.kind === "record" ? h.params[0]!.type : undefined;
  if (
    onlyParam?.kind === "record" &&
    recordParam?.kind === "entity" &&
    dispatchedRecord(ctx, h.name)
  ) {
    // The dispatch runs the body and answers the tagged result; the route
    // answers each error arm and the success body.
    const body = entryHandlerBody(
      h,
      er,
      ctx,
      paramExprs,
      repos,
      usingMikro,
      "dispatch",
      cc,
      hostPrincipal,
      tenancyHost,
      !!routeCc?.sendsETag,
      records,
    );
    dispatch = dispatchFunction(h, ctx, recordParam.name, onlyParam, body, usingMikro);
    const userArg = dispatch.usesUser
      ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
      : "";
    out.push(
      `    const handlerResult = await ${dispatchRef(ctx.name, recordParam.name)}(db, events, ${DOMAIN_NAMES.ts.binding(onlyParam.name)}${userArg}${entryArg(h, ctx)}${routeCc ? ", __cc" : ""});`,
      ...refusalAnswers(er, ctx, "handlerResult"),
      ...(routeCc?.sendsETag ? [ROW_ETAG_LINE] : []),
      ...exitLines(answers, "handlerResult"),
    );
  } else {
    out.push(
      ...entryHandlerBody(
        h,
        er,
        ctx,
        paramExprs,
        repos,
        usingMikro,
        "route",
        cc,
        hostPrincipal,
        tenancyHost,
        !!routeCc?.sendsETag,
        records,
      ),
      ...refusalAnswers(er, ctx, "handlerResult"),
      ...(routeCc?.sendsETag ? [ROW_ETAG_LINE] : []),
      ...exitLines(answers, "handlerResult"),
    );
  }
  return { lines: out, dispatch };
}
