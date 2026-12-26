// The `dispatch<Record>` entry of a handler, and the body it shares with a route.

import { readsLocalName, ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import {
  authModule,
  dispatchModule,
  NODE_MODULES,
} from "../../../../generator/typescript/layout.js";
import { ownHandle } from "../../../../generator/typescript/own-handle.js";
import { renderModuleType } from "../../../../generator/typescript/render-module-expr.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { branchAnswer } from "../../../../ir/plan/branch-answer.js";
import { crossOrgEmits } from "../../../../ir/plan/cross-org-emit.js";
import { type BodyGatePlan, bodyGatePlan } from "../../../../ir/plan/gate-ladder.js";
import {
  bodyIsolation,
  byIdLoadScope,
  handlerScope,
  LIVE_SAVES,
  savesOwedAtExit,
} from "../../../../ir/plan/index.js";
import { entryLimits, gatesTakenAhead } from "../../../../ir/plan/rate-limit.js";
import {
  handlerConcurrency,
  type RouteConcurrency,
} from "../../../../ir/plan/route-concurrency.js";
import type {
  EnrichedBoundedContextIR,
  QueryHandlerIR,
  SystemIR,
  TypeIR,
  WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import { type EntryResult, entryErrorTags } from "../../../../ir/util/entry-result.js";
import { workflowEmits } from "../../../../ir/util/walk.js";
import { repositoryName } from "../../../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../../../util/row-version.js";
import { bodyActs } from "../body-acts.js";
import { answeredArm, answersMasked, REFUSED, refusalType } from "../handler-answer.js";
import { handlerAnnouncer } from "../handler-history.js";
import { rowReads } from "../handler-reads.js";
import { answersReferencedDelete } from "../referenced-delete.js";
import { txWrapperCall } from "../routes-builder.js";
import {
  bodySends,
  type CountedEntry,
  carriedLetLines,
  countedEntryLines,
  dispatchWorkflowEvents,
  entryResultLines,
  honoWorkflowStmtTarget,
  NO_CROSS_ORG,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  savedRow,
  taggedRecord,
  transactionOpts,
} from "../workflow-builder.js";
import type { SentRecord } from "../workflow-send-builder.js";
import { maskBind } from "./responses.js";
import { type Handler, handlerEntry } from "./shared.js";

/** What a concurrency-aware route shares with its dispatch: the request's
 *  `If-Match` going in, the loaded row's version coming back for the `ETag`. */
export const CONCURRENCY_CARRIER_TS = `{ ifMatch?: string; ${ROW_VERSION_FIELD}?: number }`;

/** The lines right after the handler's versioned load: a write compares the
 *  client's `If-Match` (the loaded version when absent) with the loaded
 *  version; a read publishes the loaded version, as the `ETag` header when
 *  the body runs in the route and through the carrier when it runs in the
 *  dispatch. */
export function concurrencyLines(
  cc: RouteConcurrency,
  at: { loaded: string; id: string; viaDispatch: boolean; sendsETag: boolean; pad: string },
): string[] {
  const version = `${at.loaded}.${cc.versionField}`;
  if (cc.readsIfMatch) {
    return [
      `${at.pad}const __expected = ${ref(tsNamed(NODE_MODULES.problemDetails, "parseIfMatch"))}(__cc.ifMatch, ${version});`,
      `${at.pad}if (__expected !== ${version}) throw new ${T.ConcurrencyError}(${JSON.stringify(cc.aggregate.name)}, ${at.id});`,
    ];
  }
  if (at.viaDispatch) return [`${at.pad}__cc.${ROW_VERSION_FIELD} = ${version};`];
  return at.sendsETag ? [`${at.pad}__c.header("etag", ${T.versionETag}(${version}));`] : [];
}

/** Where the body's call gates run: next to its loads, except those a counted
 *  entry already ran ahead of its transaction. */
export function entryGatePlan(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  counted: CountedEntry,
): BodyGatePlan {
  const plan = bodyGatePlan(h.statements, ctx, "request", handlerEntry(h, ctx));
  return counted.counts ? gatesTakenAhead(plan) : plan;
}

/** A counted handler's gates and count, ahead of its body (`countedEntryLines`). */
export function countedEntry(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  paramExprs: Map<string, string>,
  crossOrg: ReadonlySet<WorkflowStmtIR>,
  principal: boolean,
  inDispatch: boolean,
): CountedEntry {
  const entry = handlerEntry(h, ctx);
  return countedEntryLines({ ...h, limits: entryLimits(h, ctx) }, ctx, {
    paramExprs,
    door: "request",
    entry,
    crossOrg,
    principal,
    inDispatch,
  });
}

/** Whether a handler's dispatch counts its calls, and so asks whether it is
 *  the entry of its request. */
const isCounted = (h: Handler, ctx: EnrichedBoundedContextIR): boolean =>
  entryLimits(h, ctx).length > 0;

/** The argument by which a route tells a counted dispatch it is the entry. */
export function entryArg(h: Handler, ctx: EnrichedBoundedContextIR): string {
  return isCounted(h, ctx) ? ", true" : "";
}

const dispatchName = (record: string): string => `dispatch${record}`;

/** A reference to the `dispatch<Record>` entry of a record of `context`. */
export const dispatchRef = (context: string, record: string): string =>
  ref(tsNamed(dispatchModule(context), dispatchName(record)));

export const NO_RECORDS: ReadonlyMap<string, SentRecord> = new Map();

/** One `dispatch<Record>` entry: its function text, the named record type it
 *  takes, and whether it takes the caller's user. */
export interface DispatchBlock {
  context: string;
  record: string;
  fn: string;
  usesUser: boolean;
  /** `export type <Record> = { … };` */
  recordDecl: string;
  /** `export async function dispatch<Record>(…) { … }` */
  lines: string[];
  /** The same function on the context's own database, for a deployable that
   *  keeps state in several (`ownHandle`): its handle parameter is taken
   *  through `onDatabase` before the body runs. */
  onDatabase(database: string): string[];
}

/** The guard of a gate that only a signed-in caller passes
 *  (`!currentUser.isSystem && …`, `gateForAnyPrincipal`). */
const REFUSES_SYSTEM = /if \(!\(+!currentUser\.isSystem\) && /;

/** Past such a guard TypeScript has narrowed the slot to `false` and refuses a
 *  comparison with `true`, so a later positive read converts it instead. */
function rereadIsSystem(lines: readonly string[]): string[] {
  const guard = lines.findIndex((l) => REFUSES_SYSTEM.test(l));
  return lines.map((line, i) =>
    guard < 0 || i <= guard
      ? line
      : line.replaceAll("(currentUser.isSystem === true)", "Boolean(currentUser.isSystem)"),
  );
}

/** `dispatch<Record>` — the one generated entry a request record is
 *  dispatched through: the handler's body (its repositories, transaction,
 *  saves, events and result) with the HTTP edge left to the caller.  The
 *  route binds the record and answers the result; a later caller (the
 *  command bus, a workflow `send`) calls the same function. */
export function dispatchFunction(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  record: string,
  param: { name: string; fields: { field: string; type: TypeIR; patched?: boolean }[] },
  routeBody: readonly string[],
  usingMikro: boolean,
): DispatchBlock {
  const dedented = routeBody.map((l) => (l.startsWith("  ") ? l.slice(2) : l));
  const body = rereadIsSystem(dedented);
  const text = body.join("\n");
  const usesUser = readsLocalName(text, "currentUser");
  const recordDecl = `export type ${record} = { ${param.fields.map((f) => `${DOMAIN_NAMES.ts.field(f.field)}${f.patched ? "?" : ""}: ${renderModuleType(f.type)}${f.patched ? " | undefined" : ""}`).join("; ")} };`;
  const params = [
    `${readsLocalName(text, "db") ? "db" : "_db"}: ${usingMikro ? TT.EntityManager : `${TT.NodePgDatabase}<typeof ${TT.schema}>`}`,
    `${readsLocalName(text, "events") ? "events" : "_events"}: ${TT.DomainEventDispatcher}`,
    `${DOMAIN_NAMES.ts.binding(param.name)}: ${record}`,
    ...(usesUser ? [`__currentUser?: import("${authModule("user-types")}").User`] : []),
    ...(isCounted(h, ctx) ? ["__entry = false"] : []),
    ...(handlerConcurrency(ctx, h) ? [`__cc: ${CONCURRENCY_CARRIER_TS} = {}`] : []),
  ];
  // The caller passes the request's user, absent on an anonymous call.  The
  // body reads it as the route that owned it did: bound as the user type (a
  // gate over `currentUser.<claim>` type-checks), with a mask's
  // `currentUser ?? null` still seeing an absent one.
  if (usesUser) {
    body.unshift(
      `  const currentUser = __currentUser as import("${authModule("user-types")}").User;`,
    );
  }
  return {
    context: ctx.name,
    record,
    fn: dispatchName(record),
    usesUser,
    recordDecl,
    lines: [`export async function ${dispatchName(record)}(${params.join(", ")}) {`, ...body, `}`],
    onDatabase: (database) =>
      params[0]!.startsWith("db:")
        ? [
            `export async function ${dispatchName(record)}(${[params[0]!.replace(/^db:/, "__given:"), ...params.slice(1)].join(", ")}) {`,
            `  const db = ${ownHandle(database, "__given")};`,
            ...body,
            `}`,
          ]
        : [`export async function ${dispatchName(record)}(${params.join(", ")}) {`, ...body, `}`],
  };
}

/** The body of a handler whose result declares an expected failure (`T or
 *  E`): it runs in ONE transaction, with aggregate events buffered until it
 *  commits.  An `error` answer rolls the whole command back — its saves and
 *  the error arm's own writes — announces nothing, and answers the error at
 *  its mapped status as problem+json; a success commits, flushes the events
 *  and answers the tagged success arm at the route's success status. */
export function entryHandlerBody(
  h: Handler,
  er: EntryResult,
  ctx: EnrichedBoundedContextIR,
  paramExprs: Map<string, string>,
  repos: readonly { aggName: string; repoName: string }[],
  usingMikro: boolean,
  /** `dispatch`: the body is the record's entry, and returns `handlerResult`;
   *  `route`: it leaves the value in that local for the route to answer. */
  mode: "route" | "dispatch",
  /** The `If-Match` comparison to run right after the versioned load. */
  cc?: RouteConcurrency,
  /** False in a deployable that resolves no caller (`requiresSignIn`). */
  principal = true,
  /** The system's tenancy, which decides the body's cross-tenant emits. */
  sys?: Pick<SystemIR, "tenancy" | "dataSources">,
  /** The route answers the loaded row's version as its `ETag`.  It is carried
   *  out of the transaction and set on the success answer alone. */
  sendsETag = false,
  records: ReadonlyMap<string, SentRecord> = NO_RECORDS,
): string[] {
  const crossOrg = sys ? crossOrgEmits(sys, h.statements) : NO_CROSS_ORG;
  const out: string[] = [];
  const all = [...repos];
  for (const arm of er.arms) {
    if (arm.kind === "aggregate" && !all.some((r) => r.aggName === arm.name)) {
      all.push({ aggName: arm.name, repoName: repositoryName(arm.name) });
    }
  }
  const handleOf = repoHandles([h.statements], h.params);
  const repoVarByAgg = new Map(all.map((r) => [r.aggName, handleOf(r.repoName)]));
  const hasEmit = workflowEmits(h.statements).length > 0;
  const counted = countedEntry(h, ctx, paramExprs, crossOrg, principal, mode === "dispatch");
  out.push(...counted.lines);
  out.push(...maskBind(answersMasked(h.returnType, ctx), mode));
  out.push(`    const __rollback = new Error("expected failure");`);
  out.push(`    let ${REFUSED} = undefined as ${refusalType(er, ctx)} | undefined;`);
  out.push(`    const __deferred = ${T.deferredDispatcher}(events);`);
  if (hasEmit) out.push(`    const workflowEvents: ${TT.Events}.DomainEvent[] = [];`);
  out.push(`    const handlerResult = await ${txWrapperCall(usingMikro)}`);
  const readScope = readScopeOf(ctx, handleOf);
  const scope = handlerScope(
    h,
    (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command",
  );
  const versionLines = (pad: string): string[] =>
    cc
      ? concurrencyLines(cc, {
          loaded: DOMAIN_NAMES.ts.binding(cc.loadedVar),
          id: renderExprWithParams(cc.idArg, paramExprs, "this", readScope),
          viaDispatch: mode === "dispatch" || sendsETag,
          sendsETag: false,
          pad,
        })
      : [];
  const acts = bodyActs({
    ctx,
    statements: h.statements,
    saves: h.savesAtExit,
    params: h.params,
    handle: "tx",
    events: "__deferred",
    handleOf,
    ...(cc ? { versionCheck: { loadIndex: cc.loadIndex, lines: versionLines } } : {}),
  });
  out.push(...acts.open(all, "      "));
  const announcer = handlerAnnouncer(ctx, h.statements, { handle: "tx", handleOf, acts });
  const answer = branchAnswer(h.statements, h.returnValue);
  const carried = carriedLetLines(answer, ctx, "      ");
  out.push(...carried.head);
  const reads = rowReads(
    announcer.wrap(
      answersReferencedDelete(
        honoWorkflowStmtTarget(
          ctx,
          entryGatePlan(h, ctx, counted),
          paramExprs,
          byIdLoadScope(h, ctx),
          "tx",
          "this",
          undefined,
          bodySends(h.statements, { handle: "tx", events: "__deferred" }, records),
          principal,
          crossOrg,
          handleOf,
          REFUSED,
          answer,
          undefined,
          acts,
        ),
      ),
    ),
    h,
    ctx,
  );
  const body = renderWorkflowStmtChunks(
    h.statements,
    reads.target,
    "      ",
    h.savesAtExit,
  ).flatMap((chunk, i) => {
    if (i < counted.gates) return [];
    if (i !== cc?.loadIndex || acts.checksVersionInAct) return chunk;
    return [...chunk, ...versionLines("      ")];
  });
  out.push(...announcer.queues("      "), ...body);
  out.push(
    ...announcer.exitSaves(savesOwedAtExit(h.statements, h.savesAtExit, LIVE_SAVES), "      "),
  );
  out.push(...carried.tail);
  out.push(
    ...entryResultLines(
      er,
      (e) => reads.answered(e, (x) => renderExprWithParams(x, paramExprs, "this", readScope)),
      "      ",
      (leaf, rendered, pad) => {
        if (leaf.arm.kind === "error") {
          return [
            `${pad}${REFUSED} = ${taggedRecord(leaf.arm.tag, rendered)};`,
            `${pad}throw __rollback;`,
          ];
        }
        const value =
          leaf.arm.kind === "aggregate"
            ? savedRow(leaf.arm.name, leaf.value, rendered, repoVarByAgg.get(leaf.arm.name)!)
            : rendered;
        const arm = answeredArm(leaf, h, value, ctx);
        return [...arm.pre.map((l) => `${pad}${l}`), `${pad}return ${arm.value};`];
      },
    ),
  );
  out.push(
    `    }${transactionOpts(bodyIsolation(scope, ctx, sys).level, usingMikro)}).catch((err: unknown) => {`,
  );
  out.push(`      if (err !== __rollback || !${REFUSED}) throw err;`);
  out.push(`      return ${REFUSED};`);
  out.push(`    });`);
  // A refusal rolled the command back: nothing is announced.
  const refused = entryErrorTags(er)
    .map((t) => `handlerResult.type === ${JSON.stringify(t)}`)
    .join(" || ");
  out.push(`    if (!(${refused})) {`);
  out.push(`      await __deferred.flush();`);
  if (hasEmit) out.push(dispatchWorkflowEvents("      ", crossOrg.size > 0));
  out.push(`    }`);
  if (mode === "dispatch") out.push(`    return handlerResult;`);
  return out;
}
