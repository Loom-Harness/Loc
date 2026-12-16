// A call to another deployable's api, made inside a workflow body, is a
// DURABLE step (ruling 783: between deployables, ask through the api and tell
// through events).  This module holds the decisions every backend renders.
//
// The caller:
//
//   * every typed call on a `resource … kind: api` binding (`callKind:
//     remote-api-op`) inside a workflow body is an api-call step, named
//     `<resource>.<operationId>`;
//   * the step sends an `Idempotency-Key` that is the EFFECT KEY: a base, the
//     step's name and its position (the ordinal of the call among the api
//     calls the body has made so far, counted from 0), spelled
//     `<base>:<step>:<position>` (`effectKeyOf`).  The base is the first of:
//     the body's run id, the id of the message that started it, the
//     `Idempotency-Key` its own request carried, else a fresh id for the one
//     execution (`EFFECT_KEY_BASES`).  A body re-run under the same base —
//     a run resumed, a message redelivered, a request retried with its key —
//     therefore sends the same keys in the same order;
//   * a network error, a 5xx or a 429 is tried again with the same key under
//     the one retry policy; any other 4xx is final (`remoteCallRetry`, row
//     787).  A call that fails for good fails the step like any step
//     (`apiStepFinalFailure`, row 788).
//
// The callee:
//
//   * a deployable whose api another backend deployable calls keeps the key
//     store (`keepsIdempotencyStore`): one `_idempotency_key` row per key,
//     scoped by the caller's principal, holding a hash of the request and the
//     first answer (`IDEMPOTENCY_COLUMNS`);
//   * a mutating request (`idempotentMethod`) that carries a key replays the
//     stored answer for the same request, answers 422 for the same key with a
//     different request (`IDEMPOTENCY_MISMATCH_STATUS`), and 409 while the
//     first request with that key is still running; a key is kept for 24
//     hours (`IDEMPOTENCY_KEY_TTL_HOURS`).  A request without the header runs
//     as before.
//
// A workflow `send` to a context in another database of the same deployable
// (`sendDelivery` → `own-database`) is keyed the same way: the step is
// `<Context>.<Record>` (`sendEffectStep`) and the position counts the
// body's sends to another database, under the first base of
// `SEND_EFFECT_KEY_BASES`.  The send runs as one transaction on the
// target's database that first claims its key in `_send_result`
// (`SEND_RESULT_COLUMNS`): a key already there answers its stored result and
// runs nothing; otherwise the handler runs and its result is stored under the
// key in the same transaction.
//
// Backends read these answers; none spells the header, the key or the table
// itself (`test/system/effect-key-census.test.ts`).

import { RUNTIME_HEADERS } from "../../util/runtime-wire-names.js";
import type { DeployableIR, ExprIR, SystemIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { apiResourceBindings } from "../util/api-resource-binding.js";
import { walkWorkflowStmtExprsDeep } from "../util/walk.js";

/** The request header that carries an effect key, as HTTP/2 spells it. */
export const EFFECT_KEY_HEADER = RUNTIME_HEADERS.idempotencyKey;

/** Where the base of an effect key comes from, in the order a body takes the
 *  first one it has. */
export const EFFECT_KEY_BASES = ["run", "message", "request-key", "execution"] as const;

/** Where the base of the effect key of a send to another database comes
 *  from, in the order a body takes the first one it has.  A body a request
 *  starts takes the request's key before its run: a crashed run of a route is
 *  undone, not resumed, so only a retried request repeats it.  A reaction
 *  takes the event that started it; a reaction that keeps a run (and is
 *  resumed) takes the run and its segment. */
export const SEND_EFFECT_KEY_BASES = ["message", "request-key", "run", "execution"] as const;

/** The effect key of the call numbered `position` (from 0) under `base`:
 *  `<base>:<step>:<position>`.  Every backend renders this spelling. */
export function effectKeyOf(base: string, step: string, position: number | string): string {
  return `${base}:${step}:${position}`;
}

/** The separator `effectKeyOf` puts between its parts, for a backend that
 *  renders the key in its own string syntax. */
export const EFFECT_KEY_SEPARATOR = ":";

type RemoteCall = Extract<ExprIR, { kind: "call" }> & { callKind: "remote-api-op" };

/** One api-call step of a workflow body. */
export interface ApiCallStep {
  /** `<resource>.<operationId>`: the step part of its effect key. */
  readonly name: string;
  readonly resource: string;
  readonly operationId: string;
  readonly method: string;
  readonly call: RemoteCall;
}

/** The step part of the effect key of a call to `operationId` through
 *  `resource`. */
export function apiCallStepName(resource: string, operationId: string): string {
  return `${resource}.${operationId}`;
}

/** The api-call step a call expression is, or `undefined` for any other
 *  expression. */
export function apiCallStepOf(e: ExprIR): ApiCallStep | undefined {
  if (e.kind !== "call" || (e as { callKind?: string }).callKind !== "remote-api-op")
    return undefined;
  const call = e as RemoteCall;
  const op = call.remoteApiOp;
  return {
    name: apiCallStepName(op.resourceName, op.operationId),
    resource: op.resourceName,
    operationId: op.operationId,
    method: op.method.toUpperCase(),
    call,
  };
}

/** The api-call steps of a workflow body, in source order, at any depth. */
export function apiCallSteps(statements: readonly WorkflowStmtIR[]): ApiCallStep[] {
  const out: ApiCallStep[] = [];
  for (const st of statements)
    walkWorkflowStmtExprsDeep(st, (e) => {
      const step = apiCallStepOf(e);
      if (step) out.push(step);
    });
  return out;
}

/** True for a method whose request the callee's key store guards: one that
 *  changes something.  A read repeats safely and stores nothing. */
export function idempotentMethod(method: string): boolean {
  return MUTATING_METHODS.has(method.toUpperCase());
}

const MUTATING_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** True when another backend deployable calls `deployable`'s api through a
 *  `resource … kind: api` binding: its database then keeps the key store. */
export function keepsIdempotencyStore(deployable: DeployableIR, sys: SystemIR): boolean {
  return sys.deployables.some((caller) =>
    apiResourceBindings(caller, sys).some((b) => b.server.name === deployable.name),
  );
}

/** The answer to a key reused with a different request. */
export const IDEMPOTENCY_MISMATCH_STATUS = 422;
/** The answer while the first request with the key is still running. */
export const IDEMPOTENCY_IN_FLIGHT_STATUS = 409;
/** How long a key is kept. */
export const IDEMPOTENCY_KEY_TTL_HOURS = 24;
/** How long a claim whose request has not answered holds its key: past it, a
 *  retry takes the key over (the first request's process died). */
export const IDEMPOTENCY_CLAIM_MS = 30_000;

/** One column of `_idempotency_key`. */
export interface IdempotencyColumn {
  readonly name: string;
  readonly type: "text" | "int" | "datetime";
  readonly nullable: boolean;
  readonly default?: string;
}

/** The columns of `_idempotency_key`, keyed by `(scope, key)`. */
export const IDEMPOTENCY_COLUMNS: readonly IdempotencyColumn[] = [
  /** A hash of the caller's principal: two users or tenants never share a key. */
  { name: "scope", type: "text", nullable: false },
  { name: "key", type: "text", nullable: false },
  /** A hash of the method, the path and the body. */
  { name: "request_hash", type: "text", nullable: false },
  /** The stored answer; null while the first request runs. */
  { name: "status", type: "int", nullable: true },
  { name: "content_type", type: "text", nullable: true },
  { name: "body", type: "text", nullable: true },
  /** Until when an unanswered claim holds the key. */
  { name: "locked_until", type: "datetime", nullable: true },
  { name: "created_at", type: "datetime", nullable: false, default: "now()" },
];

/** The primary key of `_idempotency_key`. */
export const IDEMPOTENCY_PRIMARY_KEY = ["scope", "key"] as const;

/** One column of `_send_result`. */
export interface SendResultColumn {
  readonly name: string;
  readonly type: "text" | "json" | "datetime";
  readonly nullable: boolean;
  readonly default?: string;
}

/** The columns of `_send_result`, keyed by `key`: the effect key of a send to
 *  another database, and the handler's result (null for a handler with none). */
export const SEND_RESULT_COLUMNS: readonly SendResultColumn[] = [
  { name: "key", type: "text", nullable: false },
  { name: "result", type: "json", nullable: true },
  { name: "created_at", type: "datetime", nullable: false, default: "now()" },
];

/** The primary key of `_send_result`. */
export const SEND_RESULT_PRIMARY_KEY = ["key"] as const;

// ---------------------------------------------------------------------------
// What a failed call does (rows 787, 788).  Each is this one function; a
// backend reads it and never decides either itself.
// ---------------------------------------------------------------------------

/** Which failures of an api-call step are tried again, with the same key
 *  (row 787).  How often and how long apart is the one retry policy every
 *  delivery uses. */
export interface RemoteCallRetry {
  /** A network failure (no answer). */
  readonly networkErrors: boolean;
  /** Any 5xx answer. */
  readonly serverErrors: boolean;
  /** Other statuses tried again; every other 4xx is final. */
  readonly statuses: readonly number[];
}

/** The failures of an api-call step tried again: network errors, 5xx and
 *  429 (row 787). */
export function remoteCallRetry(): RemoteCallRetry {
  return { networkErrors: true, serverErrors: true, statuses: [429] };
}

/** What an api-call step does once its call finally fails (row 788):
 *  `fail-step` — the step fails like any step: the undos of the committed
 *  steps run newest first, the run ends `failed`, and its failure names the
 *  step and the status.  There are no outcome arms. */
export function apiStepFinalFailure(): "fail-step" {
  return "fail-step";
}
