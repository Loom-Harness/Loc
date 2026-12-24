// The answer half of a route: what it declares, the lines that send a value,
// and the exit of a handler body.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { opUnionResponses } from "../../../../generator/_payload/union-wire.js";
import { DOMAIN_NAMES, SCHEMA_NAMES } from "../../../../generator/_symbols/plan.js";
import { aggregateWireRef } from "../../../../generator/typescript/aggregate-wire-names.js";
import {
  renderCacheHit,
  renderCacheStore,
} from "../../../../generator/typescript/emit/by-id-cache.js";
import { authModule, NODE_MODULES } from "../../../../generator/typescript/layout.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { type CachedHandlerRead, cachedHandlerRead } from "../../../../ir/plan/cache.js";
import type { HatchHost } from "../../../../ir/plan/handler-hatch.js";
import { entryLimits } from "../../../../ir/plan/rate-limit.js";
import type {
  handlerConcurrency,
  routeConcurrency,
} from "../../../../ir/plan/route-concurrency.js";
import { routeSuccess } from "../../../../ir/plan/route-success.js";
import type { ApiIR, EnrichedBoundedContextIR, RouteIR } from "../../../../ir/types/loom-ir.js";
import { wireTypeInfo } from "../../../../ir/types/wire-types.js";
import { entryResult } from "../../../../ir/util/entry-result.js";
import { normalizeHandlerReturn } from "../../../../ir/util/handler-contracts.js";
import { routeReplyPlan } from "../../../../ir/util/routed-handler.js";
import { reasonPhrase, successPhrase } from "../../../../ir/util/wire-policy.js";
import { ROW_VERSION_FIELD } from "../../../../util/row-version.js";
import {
  answerEmptyLine,
  answeredId,
  answerLines,
  answerSchema,
  answersRaw,
} from "../handler-answer.js";
import { type DispatchBlock, dispatchFunction, dispatchName, entryArg } from "./dispatch.js";
import type { Materialised } from "./request.js";
import {
  answersObject,
  declaredAnswer,
  replyResponseZod,
  replySpecLiteral,
  returnEntity,
  returnedInstanceRead,
  routedProblemResponseLines,
} from "./responses.js";
import { type CacheHost, cachedIdExpr, type Handler } from "./shared.js";

/** What a route answers, decided once from its handler and its statuses. */
export interface RouteAnswers {
  readonly hasReturn: boolean;
  /** The route's success status and body shape. */
  readonly success: ReturnType<typeof routeSuccess>;
  readonly plan: ReturnType<typeof routeReplyPlan>;
  /** The reply table entry the answer goes out through, spelled. */
  readonly reply: string | undefined;
  /** The aggregate a DSL-bodied handler answers. */
  readonly ret: ReturnType<typeof returnEntity>;
  /** The cached by-id read this route answers. */
  readonly cached: CachedHandlerRead | undefined;
  readonly scalar: ReturnType<typeof declaredAnswer>;
  /** The schema that says what the answer holds; a loose one says nothing. */
  readonly named: string | undefined;
  readonly looseBodySchema: string;
  readonly looseCast: string;
  /** An expected-failure result (`T or E`). */
  readonly er: ReturnType<typeof entryResult>;
}

export function planRouteAnswers(at: {
  readonly api: Pick<ApiIR, "name" | "routeStatuses">;
  readonly route: RouteIR;
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
  readonly hatchHost: HatchHost | undefined;
  readonly cacheHost: CacheHost | undefined;
}): RouteAnswers {
  const { api, route, h, ctx, hatchHost, cacheHost } = at;
  // An extern handler returns iff it declares a returnType (there's no lowered
  // returnValue — the body is bodyless); a DSL-bodied handler returns iff its
  // body ends in a `return` (`returnValue`).
  const hasReturn = h.extern ? !!h.returnType : !!h.returnValue;
  // The route's success status and body shape (a declared `httpStatus
  // <Record> -> 201`; a result of type `X id` is the object `{ id }`).
  const success = routeSuccess(api, route, h);
  const plan = routeReplyPlan(route, h, ctx);
  // A redirect's Location is checked against the deployable's own origin and
  // its `origins:` before it is sent.
  const redirects = success.status >= 300 && success.status < 400;
  const reply =
    plan && replySpecLiteral(plan, redirects ? (hatchHost?.deployable.origins ?? []) : undefined);
  // The aggregate a DSL-bodied handler answers; undefined for extern or a
  // non-entity return.
  const ret = h.extern ? undefined : returnEntity(h, ctx);
  // A SINGLE aggregate/entity return types its 200, which hono checks the
  // serialized answer against.
  const typedResponseName = hasReturn && ret && !ret.isCollection ? ret.respName : undefined;
  // The cached by-id read this route answers (`cachedHandlerRead`).
  const cached =
    // A cached answer would skip the count.
    cacheHost && !h.extern && entryLimits(h, ctx).length === 0
      ? cachedHandlerRead(cacheHost.sys, ctx, h, cacheHost.deployable)
      : undefined;
  // A scalar or declared-record answer declares its own wire schema, so the served 200 reads as the reference contract's does.
  const scalar = declaredAnswer(h, ctx);
  /** The schema that says what the answer holds; a loose one says nothing. */
  const named = typedResponseName ?? scalar?.schema;
  // A collection answer keeps a loose body but declares the array, so the
  // served document reads as the reference contract's list does.
  const answersList =
    hasReturn && !h.extern && h.returnType
      ? (() => {
          const norm = normalizeHandlerReturn(h.returnType, ctx);
          return !!norm && norm.kind !== "union" && wireTypeInfo(norm, "response").isCollection;
        })()
      : false;
  // A workflow instance read answers its instance rows: the 200 names the
  // `<Wf>InstanceResponse` the derived instance routes declare.
  const instanceRead = returnedInstanceRead(h);
  const instanceResp = instanceRead
    ? ref(tsNamed(NODE_MODULES.workflows, SCHEMA_NAMES.instanceResponse(instanceRead.workflowName)))
    : undefined;
  const instanceSchema =
    instanceResp && (instanceRead!.read.op === "all" ? `z.array(${instanceResp})` : instanceResp);
  const looseList = `z.array(z.unknown())${h.returnType?.kind === "optional" ? ".nullable()" : ""}`;
  const looseBodySchema = instanceSchema ?? (answersList ? looseList : "z.unknown()");
  // The answer's static type must fit the declared schema: an array schema
  // takes `unknown[]`, not `unknown`.
  const looseCast = instanceResp
    ? `unknown as z.infer<typeof ${instanceResp}>${instanceRead!.read.op === "all" ? "[]" : ""}`
    : answersList
      ? "unknown[]"
      : "unknown";
  return {
    hasReturn,
    success,
    plan,
    reply,
    ret,
    cached,
    scalar,
    named,
    looseBodySchema,
    looseCast,
    er: entryResult(h),
  };
}

/** The route's exit for a serialized value. */
export const exitLines = (answers: RouteAnswers, value: string, trace = false): string[] =>
  answers.reply
    ? [`    return replyWith(__c, ${value}, ${answers.success.status}, ${answers.reply}) as never;`]
    : answerLines(value, answers.success.status, trace);

/** The exit of a value no serializer made, spelled as its schema's type. */
export const rawExitLine = (answers: RouteAnswers, value: string, type: string): string =>
  answers.reply
    ? `    return replyWith(__c, ${value} as never, ${answers.success.status}, ${answers.reply}) as never;`
    : `    return __c.json(${value} as ${type}, ${answers.success.status});`;

/** The `responses: { … }` a route declares. */
export function routeResponses(at: {
  readonly route: RouteIR;
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
  readonly answers: RouteAnswers;
}): string[] {
  const { route, h, ctx, answers } = at;
  const { hasReturn, success, plan, named, looseBodySchema, er } = answers;
  /** The 200 schema, as its answer is typed. */
  const answeredAs = (schema: string): string =>
    h.extern || !hasReturn || answersRaw(h) ? schema : answerSchema(schema, h.returnType, ctx);
  // The success status declares the success arms and each error arm's status
  // its problem body, as on an operation route.
  const split =
    er && h.returnType?.kind === "union" ? opUnionResponses(h.returnType.variants, ctx) : null;
  const out: string[] = [];
  out.push(`    responses: {`);
  if (plan) {
    out.push(`      ${success.status}: ${replyResponseZod(plan, success.status, ctx)},`);
  } else if (split) {
    out.push(
      `      ${success.status}: { description: ${JSON.stringify(successPhrase(success.status))}, content: { "application/json": { schema: ${answeredAs(split.successName)} } } },`,
    );
  } else if (success.body === "id-object") {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "OK"}", content: { "application/json": { schema: Create${success.idOf}Response } } },`,
    );
  } else if (success.body === "value") {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "OK"}", content: { "application/json": { schema: ${named ? answeredAs(named) : looseBodySchema} } } },`,
    );
  } else {
    out.push(
      `      ${success.status}: { description: "${success.status === 201 ? "Created" : "No content"}" },`,
    );
  }
  for (const st of split?.errorStatuses ?? []) {
    out.push(
      `      ${st.status}: { description: ${JSON.stringify(reasonPhrase(st.status))}, content: { "application/problem+json": { schema: z.union([${T.ProblemDetails}, ${st.arms.map((a) => a.problemName).join(", ")}]) } } },`,
    );
  }
  out.push(...routedProblemResponseLines(route, h, ctx));
  out.push(`    },`);
  if (split) {
    // A status an error arm answers is declared once, with the arm's problem body.
    const armStatuses = new Set(split.errorStatuses.map((st) => `${st.status}:`));
    const seen = new Set<string>();
    const resp = out.splice(0);
    const declared = resp.slice(1, -1).filter((l) => {
      const key = l.trim().split(" ")[0]!;
      if (!armStatuses.has(key)) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    // Ascending by status, as every other route declares them.
    declared.sort((a, b) => Number(a.trim().split(":")[0]) - Number(b.trim().split(":")[0]));
    out.push(resp[0]!, ...declared, resp[resp.length - 1]!);
  }
  return out;
}

/** A handler body with its answer: the route's lines, and the record's
 *  `dispatch<Record>` entry when the body moves there. */
export interface AnsweredBody {
  readonly lines: readonly string[];
  readonly dispatch?: DispatchBlock | undefined;
}

/** The body's lines followed by its answer. */
export function answerBody(at: {
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
  readonly usingMikro: boolean;
  readonly emitTrace: boolean;
  readonly answers: RouteAnswers;
  readonly cc: ReturnType<typeof handlerConcurrency>;
  readonly routeCc: ReturnType<typeof routeConcurrency>;
  /** The handler's one param, when it has one. */
  readonly onlyParam: Materialised | undefined;
  /** The handler is the one catcher of its record: its body becomes the
   *  record's dispatch entry, which the route calls. */
  readonly dispatchesRecord: boolean;
  readonly body: readonly string[];
  /** The expression that holds the body's value, serialized. */
  readonly value: string | undefined;
}): AnsweredBody {
  const { h, ctx, usingMikro, emitTrace, answers, cc, routeCc } = at;
  const { onlyParam, dispatchesRecord, body, value } = at;
  const { success, cached, ret, scalar, looseCast } = answers;
  const idObject = success.body === "id-object";
  const raw = answersRaw(h);
  const cachedId = cached && !idObject ? cachedIdExpr(cached) : undefined;
  const cachedType = ret && `ReturnType<typeof ${aggregateWireRef(ret.agg)}>`;
  const logsAnswer = emitTrace && answersObject(h, success.body);
  /** The lines that answer the serialized value held in `value`. */
  const exits = (value: string): string[] =>
    raw
      ? [rawExitLine(answers, value, scalar?.ts ?? looseCast)]
      : exitLines(answers, idObject ? answeredId(value) : value, logsAnswer);
  /** A cached read's lines: a hit answers ahead of the body. */
  const hit = (): string[] =>
    cached && cachedId && cachedType
      ? renderCacheHit(
          cached.read,
          cachedId,
          cachedType,
          "    ",
          "__c",
          (wire) => `${ref(tsNamed(NODE_MODULES.wire, "answer"))}(__c, ${wire}, 200)`,
        )
      : [];
  const store = (value: string, etag: string): string[] =>
    cached && cachedId ? renderCacheStore(cached.read, cachedId, value, etag, "    ", "__c") : [];
  const record = onlyParam?.kind === "record" ? h.params[0]!.type : undefined;
  if (onlyParam?.kind === "record" && record?.kind === "entity" && dispatchesRecord) {
    const entry = value === undefined ? body : [...body, `    return ${value};`];
    const dispatch = dispatchFunction(ctx.name, record.name, onlyParam, entry, usingMikro);
    const usesUser = entry.some((l) => /\bcurrentUser\b/.test(l));
    const userArg = usesUser
      ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
      : "";
    const call = `${dispatchName(record.name)}(db, events, ${DOMAIN_NAMES.ts.binding(onlyParam.name)}${userArg}${entryArg(h, ctx)}${routeCc ? ", __cc" : ""})`;
    if (value === undefined) {
      return { lines: [`    await ${call};`, answerEmptyLine(success.status)], dispatch };
    }
    const etag = `versionETag(__cc.${ROW_VERSION_FIELD}!)`;
    return {
      lines: [
        ...hit(),
        `    const __result = await ${call};`,
        ...(routeCc?.sendsETag ? [`    __c.header("etag", ${etag});`] : []),
        ...store("__result", routeCc?.sendsETag ? etag : "null"),
        ...exits("__result"),
      ],
      dispatch,
    };
  }
  if (value === undefined) return { lines: [...body, answerEmptyLine(success.status)] };
  if (cached && cachedId) {
    const etag =
      routeCc?.sendsETag && cc
        ? `versionETag(${DOMAIN_NAMES.ts.binding(cc.loadedVar)}.${cc.versionField})`
        : "null";
    return {
      lines: [
        ...hit(),
        ...body,
        `    const __out = ${value};`,
        ...store("__out", etag),
        ...exits("__out"),
      ],
    };
  }
  return { lines: [...body, ...exits(value)] };
}
