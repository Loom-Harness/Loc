// The `dispatch<Record>` entry of a handler, and the body it shares with a route.

import { readsLocalName, ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../../generator/_symbols/plan.js";
import { renderWorkflowStmtChunks } from "../../../../generator/_workflow/stmt-target.js";
import { dispatchModule, NODE_MODULES } from "../../../../generator/typescript/layout.js";
import { STORE_WORK } from "../../../../generator/typescript/open-repository.js";
import { renderModuleType } from "../../../../generator/typescript/render-module-expr.js";
import { T, TT } from "../../../../generator/typescript/ts-symbols.js";
import { branchAnswer } from "../../../../ir/plan/branch-answer.js";
import { createOmissions } from "../../../../ir/plan/create-omissions.js";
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
import type { EntryResult } from "../../../../ir/util/entry-result.js";
import { bodyCreatesNeedCurrentUser } from "../../../../ir/util/op-gates.js";
import { workflowEmits } from "../../../../ir/util/walk.js";
import { repositoryName } from "../../../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../../../util/row-version.js";
import { bodyActs } from "../body-acts.js";
import {
  inTransaction,
  onDatabaseLine,
  raiseCollected,
  sentHandlerLevel,
  WORK,
  withoutUnread,
} from "../body-frame.js";
import { answerAsksCaller, answeredArm, REFUSED, refusalType } from "../handler-answer.js";
import { handlerAnnouncer } from "../handler-history.js";
import { rowReads } from "../handler-reads.js";
import { answersReferencedDelete } from "../referenced-delete.js";
import { SENT_RECORD } from "../workflow/shared.js";
import {
  bodySends,
  type CountedEntry,
  carriedLetLines,
  countedEntryLines,
  entryResultLines,
  honoWorkflowStmtTarget,
  NO_CROSS_ORG,
  readScopeOf,
  renderExprWithParams,
  repoHandles,
  savedRow,
  taggedRecord,
} from "../workflow-builder.js";
import type { SentRecord } from "../workflow-send-builder.js";
import { maskBind } from "./responses.js";
import { answersPage, callerLine, type Handler, handlerEntry } from "./shared.js";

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

const pageName = (record: string): string => `page${record}`;

/** A reference to the entry of `h`: `page<Record>` for a paged query, else
 *  `dispatch<Record>`. */
export const entryRef = (context: string, h: Handler, record: string): string =>
  ref(tsNamed(dispatchModule(context), answersPage(h) ? pageName(record) : dispatchName(record)));

/** The parameter a `page<Record>` takes the wanted page in. */
export const PAGE = "__page";

export const NO_RECORDS: ReadonlyMap<string, SentRecord> = new Map();

/** One `dispatch<Record>` entry: its function text and the named record type it
 *  takes. */
export interface DispatchBlock {
  context: string;
  record: string;
  fn: string;
  /** It answers a page: a route alone calls it, so the bus has no entry for it. */
  paged: boolean;
  /** `export type <Record> = { … };` */
  recordDecl: string;
  /** `export async function dispatch<Record>(…) { … }` */
  lines: string[];
  /** The same function on the context's own database, for a deployable that
   *  keeps state in several. */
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
  param: RecordParam,
  routeBody: readonly string[],
): DispatchBlock {
  const page = answersPage(h);
  const name = page ? pageName(record) : dispatchName(record);
  const passesOn = bodyCreatesNeedCurrentUser(h.statements, ctx);
  return entryFunction(h, passesOn, ctx, record, name, param, routeBody, page, [
    ...(isCounted(h, ctx) ? ["__entry = false"] : []),
    ...(handlerConcurrency(ctx, h) ? [`__cc: ${CONCURRENCY_CARRIER_TS} = {}`] : []),
  ]);
}

/** `page<Record>` — the same for a paged query: its gates, the read of one page and the
 *  rows' serializer.  The route binds the record and the page. */
export function pageFunction(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
  record: string,
  param: RecordParam,
  controls: readonly ("page" | "pageSize" | "sort" | "dir")[],
  routeBody: readonly string[],
): DispatchBlock {
  const type = (c: string): string => (c === "page" || c === "pageSize" ? "number" : "string");
  const page = `${PAGE}: { ${controls.map((c) => `${c}: ${type(c)}`).join("; ")} }`;
  return entryFunction(h, true, ctx, record, pageName(record), param, routeBody, true, [page]);
}

interface RecordParam {
  readonly name: string;
  readonly fields: readonly {
    readonly field: string;
    readonly type: TypeIR;
    readonly mayBeAbsent?: boolean;
  }[];
}

function entryFunction(
  h: Handler,
  /** It hands its caller on as the writer or the reader of a row. */
  passesOn: boolean,
  ctx: EnrichedBoundedContextIR,
  record: string,
  fn: string,
  param: RecordParam,
  routeBody: readonly string[],
  paged: boolean,
  further: readonly string[],
): DispatchBlock {
  const dedented = routeBody.map((l) => (l.startsWith("  ") ? l.slice(2) : l));
  const body = rereadIsSystem(dedented);
  const text = body.join("\n");
  const works = readsLocalName(text, WORK) || readsLocalName(text, "currentUser");
  const recordDecl = `export type ${record} = { ${param.fields.map((f) => `${DOMAIN_NAMES.ts.field(f.field)}${f.mayBeAbsent ? "?" : ""}: ${renderModuleType(f.type)}${f.mayBeAbsent ? " | undefined" : ""}`).join("; ")} };`;
  const recordName = DOMAIN_NAMES.ts.binding(param.name);
  // The creates read the fields as sent; the rest of the body reads one left
  // out as `null`.
  const { fields: asSent, readBeside } = createOmissions(ctx, h);
  const params = [
    `${works ? WORK : "_work"}: ${STORE_WORK}`,
    `${readBeside ? SENT_RECORD : readsLocalName(text, recordName) ? recordName : `_${recordName}`}: ${record}`,
    ...further,
  ];
  const lines = (database?: string): string[] => {
    const [work, ...rest] = params;
    const given = works && database !== undefined;
    return [
      `export async function ${fn}(${[given ? work!.replace(WORK, "__given") : work, ...rest].join(", ")}) {`,
      ...(given ? onDatabaseLine("__given", database, "  ") : []),
      ...(readBeside
        ? [
            `  const ${recordName} = { ...${SENT_RECORD}, ${[...asSent].map((n) => `${DOMAIN_NAMES.ts.field(n)}: ${SENT_RECORD}.${DOMAIN_NAMES.ts.field(n)} ?? null`).join(", ")} };`,
          ]
        : []),
      ...callerLine(h, passesOn, body, "  "),
      ...withoutUnread(body),
      `}`,
    ];
  };
  return {
    context: ctx.name,
    record,
    fn,
    paged,
    recordDecl,
    lines: lines(),
    onDatabase: lines,
  };
}

/** The body of a handler whose result declares an expected failure (`T or
 *  E`): it runs in ONE transaction, with aggregate events buffered until it
 *  commits.  An `error` answer rolls the whole command back — its saves and
 *  the error arm's own writes — announces nothing, and answers the error at
 *  its mapped status as problem+json; a success commits, sends the events
 *  and answers the tagged success arm at the route's success status. */
export function entryHandlerBody(
  h: Handler,
  er: EntryResult,
  ctx: EnrichedBoundedContextIR,
  paramExprs: Map<string, string>,
  repos: readonly { aggName: string; repoName: string }[],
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
  out.push(...maskBind(answerAsksCaller(h.returnType, ctx)));
  out.push(`    const __rollback = new Error("expected failure");`);
  out.push(`    let ${REFUSED} = undefined as ${refusalType(er, ctx)} | undefined;`);
  const inTx: string[] = [];
  if (hasEmit) inTx.push(`      const workflowEvents: ${TT.Events}.DomainEvent[] = [];`);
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
    handleOf,
    ...(cc ? { versionCheck: { loadIndex: cc.loadIndex, lines: versionLines } } : {}),
  });
  inTx.push(...acts.open(all, "      "));
  const announcer = handlerAnnouncer(ctx, h.statements, { handleOf, acts });
  const answer = branchAnswer(h.statements, h.returnValue);
  const carried = carriedLetLines(answer, ctx, "      ");
  inTx.push(...carried.head);
  const reads = rowReads(
    announcer.wrap(
      answersReferencedDelete(
        honoWorkflowStmtTarget(
          ctx,
          entryGatePlan(h, ctx, counted),
          paramExprs,
          byIdLoadScope(h, ctx),
          acts,
          "this",
          bodySends(h.statements, records),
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
  inTx.push(...announcer.queues("      "), ...body);
  inTx.push(
    ...announcer.exitSaves(savesOwedAtExit(h.statements, h.savesAtExit, LIVE_SAVES), "      "),
  );
  inTx.push(...carried.tail);
  inTx.push(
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
        return [
          ...arm.pre.map((l) => `${pad}${l}`),
          ...(hasEmit ? [raiseCollected(pad)] : []),
          `${pad}return ${arm.value};`,
        ];
      },
    ),
  );
  out.push(
    ...inTransaction({
      pad: "    ",
      head: "const handlerResult = ",
      body: inTx,
      level: sentHandlerLevel(h, bodyIsolation(scope, ctx, sys).level),
      tail: ".catch((err: unknown) => {",
      // Caught here, so in a savepoint of its own when a transaction is open.
      how: "transaction",
    }),
    `      if (err !== __rollback || !${REFUSED}) throw err;`,
    `      return ${REFUSED};`,
    `    });`,
  );
  if (mode === "dispatch") out.push(`    return handlerResult;`);
  return out;
}
