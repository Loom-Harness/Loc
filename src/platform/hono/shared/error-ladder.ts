// The `app.onError` of a Hono router that serves domain routes: the one ladder
// that maps every domain fault to its RFC 7807 answer, logs it at its catalog
// level and counts it in `domain_faults_total`.  The project holds it once, in
// `platform/error-answers.ts`; a router serving one aggregate's derived routes
// and a router serving an api's explicit routes both use it, so a fault answers,
// logs and counts alike wherever it is raised.
//
// Arms are gated on what the deployable's aggregates can raise: a model with no
// `unique` key has no unique-violation arm, one with no versioned aggregate no
// conflict arm.  The log lines name the aggregate only when the router serves
// exactly one.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { renderHonoLogCall } from "../../../generator/_obs/render-hono.js";
import {
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
} from "../../../generator/_persistence/pg-sqlstate.js";
import { databaseArmLines } from "../../../generator/typescript/database-arms.js";
import { indexRowTooLargeArm } from "../../../generator/typescript/index-row-arm.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { savePreconditionArmLines } from "../../../generator/typescript/save-precondition-arm.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { domainFloorAnswer } from "../../../generator/typescript/value-object-problem.js";
import { aggregateCanConflict } from "../../../ir/enrich/version-check.js";
import { UPSTREAM_FAILED } from "../../../ir/plan/ports.js";
import { RATE_LIMITED_PROBLEM_CODE, RATE_LIMITED_STATUS } from "../../../ir/plan/rate-limit.js";
import { recordsCanRefuseReference } from "../../../ir/plan/ref-scope.js";
import { referencedDeleteAnswer } from "../../../ir/plan/referenced-delete.js";
import { contextsCallUpstream } from "../../../ir/plan/upstream-answer.js";
import type {
  AggregateIR,
  BoundedContextIR,
  CommandHandlerIR,
  QueryHandlerIR,
} from "../../../ir/types/loom-ir.js";
import { aggregatesHaveUniqueKeys } from "../../../ir/util/aggregate-flags.js";
import {
  reasonPhrase,
  wireCode,
  wireFixedDetail,
  wireStatus,
  wireTitle,
} from "../../../ir/util/wire-policy.js";
import { writesCanTripDanglingReference } from "./dangling-reference.js";
import { nodeHasDomainFloorAnswer } from "./domain-floor.js";
import { referencedDeleteArmLines } from "./referenced-delete.js";

type StructuralStatuses = BoundedContextIR["structuralErrorStatuses"];

/** What a router's ladder answers. */
export interface ErrorLadderScope {
  /** The contexts the deployable hosts: the app-wide status fold and the
   *  domain-floor answer are read off them. */
  readonly contexts: readonly BoundedContextIR[];
  /** Some route raises the not-implemented stub's 501 (an extern body). */
  readonly externBody: boolean;
  /** Some handler or workflow reaches a delete, so the ladder answers the
   *  still-referenced refusal (`ReferencedInUseError`). */
  readonly referencedDelete?: boolean;
  /** Some handler or create is `rateLimited`, so the ladder answers 429. */
  readonly rateLimited?: boolean;
}

/** The 429 arm: `Retry-After` carries the seconds left in the window. */
export function rateLimitArmLines(named: string): string[] {
  const error = ref(tsNamed(NODE_MODULES.rateLimitStore, "RateLimitedError"));
  return [
    `    if (err instanceof ${error}) {`,
    `      ${renderHonoLogCall("disallowed", `${named}message: err.message, status: ${RATE_LIMITED_STATUS}`)}`,
    `      c.header("retry-after", String(err.retryAfter));`,
    `      return problem(${RATE_LIMITED_STATUS}, ${JSON.stringify(reasonPhrase(RATE_LIMITED_STATUS))}, err.message, ${JSON.stringify(RATE_LIMITED_PROBLEM_CODE)});`,
    `    }`,
  ];
}

/** Whether a router whose routes reach these aggregates' operations and these
 *  handlers can see `NotImplementedError`: an `extern` operation's or `extern`
 *  handler's scaffold-once stub is the only thing that throws it.  A router's
 *  reach is every operation of every aggregate it can load — an explicit
 *  handler calls an operation as freely as a derived route does — so the
 *  not-implemented answer is 501 at whichever door the call came through. */
export function raisesNotImplemented(
  aggregates: readonly AggregateIR[],
  handlers: readonly (CommandHandlerIR | QueryHandlerIR)[] = [],
): boolean {
  return (
    aggregates.some((a) => a.operations.some((o) => o.extern)) || handlers.some((h) => h.extern)
  );
}

/** A router's use of the ladder.  `aggregate` is the one aggregate the router is
 *  for, named in each fault's log line; absent when it serves several. */
export const errorLadderUse = (aggregate?: string): string =>
  `  app.onError(${ref(tsNamed(NODE_MODULES.errorAnswers, "answerErrors"))}(${aggregate ? JSON.stringify(aggregate) : ""}));`;

/** `platform/error-answers.ts` — the ladder itself. */
export function renderErrorAnswers(scope: ErrorLadderScope): string {
  const { contexts } = scope;
  const aggregates = contexts.flatMap((c) => c.aggregates);
  const structuralMap: StructuralStatuses = contexts[0]?.structuralErrorStatuses;
  const named = "...named, ";
  // A route may append to a stream or start a workflow, whose saves refuse a reference too.
  const hasDangling =
    writesCanTripDanglingReference(contexts) || recordsCanRefuseReference(contexts);
  const hasUniqueKeys = aggregatesHaveUniqueKeys(aggregates);
  const canConflict = aggregates.some((a) => aggregateCanConflict(a));
  const floorAnswer = contexts.some(nodeHasDomainFloorAnswer);

  const disallowedStatus = wireStatus("state-gate", structuralMap);
  const uniquenessStatus = wireStatus("unique-conflict", structuralMap);
  const concurrencyStatus = wireStatus("version-conflict", structuralMap);
  const domainStatus = wireStatus("domain-floor", structuralMap);
  const forbiddenStatus = wireStatus("forbidden", structuralMap);
  const notFoundStatus = wireStatus("not-found", structuralMap);
  // RFC 9110 §15.6.2: an `extern` body still on its generated stub answers 501,
  // a runtime arm outside any declared error contract.
  const notImplementedStatus = wireStatus("not-implemented");
  // The statuses `problem()` is called with: the base set, plus each
  // conditional arm's.  With no override every conflict is 409.
  const statuses = new Set<number>([
    forbiddenStatus,
    notFoundStatus,
    domainStatus,
    wireStatus("internal"),
    disallowedStatus,
  ]);
  if (hasUniqueKeys) statuses.add(uniquenessStatus);
  if (canConflict) statuses.add(concurrencyStatus);
  if (scope.externBody) statuses.add(notImplementedStatus);
  // A port call or a mail that failed.
  const callsUpstream = contextsCallUpstream(contexts);
  if (callsUpstream) statuses.add(UPSTREAM_FAILED.status);
  const referenced = referencedDeleteAnswer({ structuralErrorStatuses: structuralMap });
  if (scope.referencedDelete) statuses.add(referenced.status);
  if (scope.rateLimited) statuses.add(RATE_LIMITED_STATUS);
  const union = [...statuses].sort((a, b) => a - b).join(" | ");
  const pgCode = (code: string): string => `${T.sqlState}(err) === ${JSON.stringify(code)}`;
  const internal = wireStatus("internal");

  const lines: string[] = [];
  lines.push(
    "// Auto-generated.  Do not edit by hand.",
    `import type { Context } from "hono";`,
    "",
    "/** The `app.onError` of a router: every error a route raises, as its problem",
    " *  document, log line and fault count.  `aggregate` is named in the log line. */",
    "export function answerErrors(aggregate?: string): (err: Error, c: Context) => Response {",
    "  const named = aggregate === undefined ? {} : { aggregate };",
    "  return (err, c) => {",
  );
  lines.push(...databaseArmLines());
  lines.push(`    const traceId = c.get("requestId") ?? "";`);
  lines.push(
    `    const problem = (status: ${union}, title: string, detail: string, code: string, params?: Parameters<typeof ${T.problemParams}>[2]) => ${T.answerProblem}(c, status, { title, detail, code, ...${T.problemParams}(code, c.req.path, params) }, { "x-request-id": traceId });`,
  );
  lines.push(`    if (err instanceof ${T.ForbiddenError}) {`);
  lines.push(
    `      ${renderHonoLogCall("forbidden", `${named}message: err.message, status: ${forbiddenStatus}`)}`,
  );
  lines.push(`      ${T.recordDomainFault}("forbidden");`);
  // `err.detail`, not `err.message`: the log line keeps the gate's source
  // text, the body carries the constant `Forbidden`.
  lines.push(
    `      return problem(${forbiddenStatus}, ${JSON.stringify(wireTitle("forbidden", structuralMap))}, err.detail, ${JSON.stringify(wireCode("forbidden"))});`,
  );
  lines.push(`    }`);
  lines.push(`    if (err instanceof ${T.DisallowedError}) {`);
  lines.push(
    `      ${renderHonoLogCall("disallowed", `${named}message: err.message, status: ${disallowedStatus}`)}`,
  );
  lines.push(`      ${T.recordDomainFault}("disallowed");`);
  lines.push(
    `      return problem(${disallowedStatus}, ${JSON.stringify(wireTitle("state-gate"))}, err.message, err.problemCode);`,
  );
  lines.push(`    }`);
  lines.push(`    if (err instanceof ${T.DomainError}) {`);
  lines.push(
    `      ${renderHonoLogCall("domainError", `${named}message: err.message, status: ${domainStatus}`)}`,
  );
  lines.push(`      ${T.recordDomainFault}("domain_error");`);
  lines.push(
    `      return ${domainFloorAnswer(floorAnswer, domainStatus, wireTitle("domain-floor", structuralMap), `problem(${domainStatus}, ${JSON.stringify(wireTitle("domain-floor", structuralMap))}, err.message, err.problemCode)`)};`,
  );
  lines.push(`    }`);
  lines.push(`    if (err instanceof ${T.AggregateNotFoundError}) {`);
  lines.push(`      ${renderHonoLogCall("notFound", `${named}status: ${notFoundStatus}`)}`);
  lines.push(`      ${T.recordDomainFault}("not_found");`);
  lines.push(
    `      return problem(${notFoundStatus}, ${JSON.stringify(wireTitle("not-found", structuralMap))}, err.message, ${JSON.stringify(wireCode("not-found"))});`,
  );
  lines.push(`    }`);
  // A handler's delete hit a row another row still names: the request door's
  // still-referenced refusal, answered as the derived destroy route answers it.
  if (scope.referencedDelete) lines.push(...referencedDeleteArmLines(referenced, named));
  if (scope.rateLimited) lines.push(...rateLimitArmLines(named));
  // A foreign_key_violation reaching the shared handler is a DANGLING
  // reference: a well-formed id for a row that is not there, refused on
  // semantic grounds as the domain floor.  The still-referenced DELETE trips
  // the same SQLSTATE but is answered at the delete itself: locally on the
  // destroy route, as `ReferencedInUseError` in a handler.
  if (hasDangling) {
    lines.push(`    if (${pgCode(PG_FOREIGN_KEY_VIOLATION)}) {`);
    lines.push(
      `      ${renderHonoLogCall("domainError", `${named}message: ${JSON.stringify(wireFixedDetail("dangling-reference"))}, status: ${domainStatus}`)}`,
    );
    lines.push(`      ${T.recordDomainFault}("domain_error");`);
    lines.push(
      `      return problem(${domainStatus}, ${JSON.stringify(wireTitle("domain-floor", structuralMap))}, ${JSON.stringify(wireFixedDetail("dangling-reference"))}, ${JSON.stringify(wireCode("dangling-reference"))});`,
    );
    lines.push(`    }`);
  }
  // A unique_violation: a declared `unique` key was breached.  The driver
  // wrapper carries the SQLSTATE and constraint on `err.cause`; read both.
  if (hasUniqueKeys) {
    lines.push(`    if (${pgCode(PG_UNIQUE_VIOLATION)}) {`);
    lines.push(
      `      ${renderHonoLogCall("disallowed", `${named}message: ${T.violatedConstraint}(err) ?? "unique_violation", status: ${uniquenessStatus}`)}`,
    );
    lines.push(`      ${T.recordDomainFault}("disallowed");`);
    lines.push(
      `      return problem(${uniquenessStatus}, ${JSON.stringify(wireTitle("unique-conflict"))}, ${JSON.stringify(wireFixedDetail("unique-conflict"))}, ${JSON.stringify(wireCode("unique-conflict"))});`,
    );
    lines.push(`    }`);
  }
  // An optimistic-concurrency conflict: the guarded write found the row
  // changed.  Its own log event keeps a stale write apart from a uniqueness
  // clash or a state-gate refusal.
  if (canConflict) {
    lines.push(`    if (err instanceof ${T.ConcurrencyError}) {`);
    lines.push(
      `      ${renderHonoLogCall("conflict", `${named}message: err.message, status: ${concurrencyStatus}`)}`,
    );
    lines.push(`      ${T.recordDomainFault}("conflict");`);
    lines.push(
      `      return problem(${concurrencyStatus}, ${JSON.stringify(wireTitle("version-conflict"))}, err.message, ${JSON.stringify(wireCode("version-conflict"))});`,
    );
    lines.push(`    }`);
  }
  lines.push(...savePreconditionArmLines(contexts));
  // An unfilled extern body throws the not-implemented stub: the
  // implementation is absent (501), not a server fault.  The message names the
  // file to fill in and goes to the log only.
  if (scope.externBody) {
    lines.push(`    if (err instanceof ${T.NotImplementedError}) {`);
    lines.push(
      `      ${renderHonoLogCall("internalError", `error: err.message, status: ${notImplementedStatus}`)}`,
    );
    lines.push(
      `      return problem(${notImplementedStatus}, ${JSON.stringify(wireTitle("not-implemented"))}, ${JSON.stringify(wireFixedDetail("not-implemented"))}, ${JSON.stringify(wireCode("not-implemented"))});`,
    );
    lines.push(`    }`);
  }
  // A port call or a mail that failed (the call logged it): 502.
  if (callsUpstream) {
    lines.push(`    if (err instanceof ${T.UpstreamFailed}) {`);
    lines.push(
      `      return problem(${UPSTREAM_FAILED.status}, ${JSON.stringify(UPSTREAM_FAILED.title)}, ${JSON.stringify(UPSTREAM_FAILED.detail)}, ${JSON.stringify(UPSTREAM_FAILED.code)});`,
    );
    lines.push(`    }`);
  }
  // The inner exception a hand-written body threw reaches the operator through
  // the log; the wire gets the constant detail every 500 sends.
  lines.push(`    if (err instanceof ${T.ExternHandlerError}) {`);
  lines.push(
    `      ${renderHonoLogCall("externHandlerThrew", "aggregate: err.aggName, op: err.opName, error: err.message")}`,
  );
  lines.push(
    `      return problem(${internal}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId });`,
  );
  lines.push(`    }`);
  lines.push(...indexRowTooLargeArm(named));
  // A fault the framework raised itself (a malformed JSON body at 400) is a
  // client fault, not a server one.
  lines.push(`    if (err instanceof ${T.HTTPException}) {`);
  lines.push(`      ${renderHonoLogCall("clientError", "error: err.message, status: err.status")}`);
  lines.push(
    `      return ${T.answerProblem}(c, err.status, ${T.frameworkProblemFields}(err.status, err.message), { "x-request-id": traceId });`,
  );
  lines.push(`    }`);
  lines.push(
    `    ${renderHonoLogCall("internalError", `error: err instanceof Error ? err.message : String(err), status: ${internal}`)}`,
  );
  lines.push(
    `    return problem(${internal}, ${JSON.stringify(wireTitle("internal"))}, ${JSON.stringify(wireFixedDetail("internal"))}, ${JSON.stringify(wireCode("internal"))}, { requestId: traceId });`,
  );
  lines.push("  };", "}", "");
  return lines.join("\n");
}
