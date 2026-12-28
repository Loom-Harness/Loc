// A call to another deployable's api, made inside a workflow body, carries an
// effect key so a repeat of the body repeats the call harmlessly (ruling 783:
// between deployables, ask through the api and tell through events).  This
// module holds the decisions every backend renders.
//
// The caller:
//
//   * every typed call on a `resource … kind: api` binding (`callKind:
//     remote-api-op`) inside a workflow body is an api-call step, named
//     `<resource>.<operationId>`;
//   * the step sends an `Idempotency-Key` that is the EFFECT KEY: a base, the
//     step's name and its position (the ordinal of the call among the api
//     calls the body has made so far, counted from 0), spelled
//     `<base>:<step>:<position>` (`effectKeyOf`).  The base is made from the
//     first of: the id of the message that started it, the `Idempotency-Key`
//     its own request carried, else it is a fresh id for the one execution
//     (`EFFECT_KEY_BASES`).  A message's id is shared by every handler it
//     starts and a request's key is chosen by the client, so neither is a base
//     by itself: the base also names the handler, and for a request the caller
//     (`EFFECT_KEY_PARTS`).  A body re-run under the same base —
//     a message redelivered, a request retried with its key —
//     therefore sends the same keys in the same order;
//   * a network error, a 5xx or a 429 is tried again with the same key under
//     the one retry policy; any other 4xx is final (`remoteCallRetry`, row
//     787).  A call that fails for good fails the body: its transaction
//     rolls back, and a reaction's delivery is retried.
//
// The callee:
//
//   * a backend deployable with a database keeps the key store
//     (`keepsIdempotencyStore`; a frozen one has the table only when another deployable
//     calls it): one `_idempotency_key` row per key, scoped by the caller's
//     principal, holding a hash of the request and the first answer
//     (`IDEMPOTENCY_COLUMNS`).  Another caller presenting the key answers 403;
//   * a mutating request (`idempotentMethod`) that carries a key replays the
//     stored answer for the same request, answers 422 for the same key with a
//     different request (`IDEMPOTENCY_MISMATCH_STATUS`), and 409 while the
//     first request with that key is still running; a key is kept for 24
//     hours (`IDEMPOTENCY_KEY_TTL_HOURS`).  A request without the header runs
//     as before.
//
// A workflow start that a `send` reaches (from a workflow or a route) takes
// that send's effect key as its base, so a retry of the sender repeats the
// started body's keys; the sender numbers such a send with its sends to
// another database.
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

import { OUTBOX_RETENTION_DEFAULT_DAYS, OUTBOX_RETENTION_ENV } from "../../util/channels.js";
import { RUNTIME_HEADERS } from "../../util/runtime-wire-names.js";
import { SYSTEM_TABLE_PLACEMENT } from "../../util/system-table-placement.js";
import { TENANT_COLUMN } from "../../util/tenant-names.js";
import type { DeployableIR, ExprIR, SystemIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { apiResourceBindings } from "../util/api-resource-binding.js";
import { walkWorkflowStmtExprsDeep } from "../util/walk.js";
import type { SystemTables } from "./system-tables.js";

/** The request header that carries an effect key, as HTTP/2 spells it. */
export const EFFECT_KEY_HEADER = RUNTIME_HEADERS.idempotencyKey;

/** Where the base of an effect key comes from, in the order a body takes the
 *  first one it has. */
export const EFFECT_KEY_BASES = ["message", "request-key", "execution"] as const;

/** What the base of a body's effect keys is told apart by, in the order it is
 *  digested; the base is then `<kind>:<digest>` (`effectKeyBase`).
 *
 *  - `handler`: which body runs (`workflowConsumerKey`, `workflowStartKey`,
 *    `commandHandlerKey`).  Two workflows that react to one message each act.
 *  - `caller`: whose request it is, by the digest the key store's `scope`
 *    holds.  Two callers who choose one key never share a result.
 *  - `id`: the message's id, or the request's key. */
export const EFFECT_KEY_PARTS = {
  message: ["handler", "id"],
  "request-key": ["handler", "caller", "id"],
} as const satisfies Record<
  Exclude<(typeof EFFECT_KEY_BASES)[number], "execution">,
  readonly ("handler" | "caller" | "id")[]
>;

export type KeyedBase = keyof typeof EFFECT_KEY_PARTS;

/** What every base of `kind` starts with. */
function effectKeyBasePrefix(kind: KeyedBase): string {
  return `${kind}${EFFECT_KEY_SEPARATOR}`;
}

/** The one spelling of a base: its parts, as a JSON list in the order of
 *  `EFFECT_KEY_PARTS`, digested.  The digest keeps the key short enough for an
 *  outside provider and names no caller to it.  `parts` and `digest` are the
 *  values, or the target's source text for them. */
export function effectKeyBase(
  kind: KeyedBase,
  parts: Readonly<Record<"handler" | "caller" | "id", string>>,
  digest: (parts: readonly string[]) => string,
): string {
  return effectKeyBasePrefix(kind) + digest(EFFECT_KEY_PARTS[kind].map((p) => parts[p]));
}

/** The handler part of a command handler's keys. */
export function commandHandlerKey(context: string, handler: string): string {
  return `${context}/command/${handler}`;
}

/** The base of the effect key of a send to another database is the first of
 *  `EFFECT_KEY_BASES` a body has. */
export const SEND_EFFECT_KEY_BASES = EFFECT_KEY_BASES;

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
function apiCallStepOf(e: ExprIR): ApiCallStep | undefined {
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

/** True when `deployable`'s database keeps the key store: every command a
 *  deployable with a database serves is deduped.  A frozen backend (one whose
 *  system tables keep the frozen placement) keeps it only when another
 *  deployable calls its api through a `resource … kind: api` binding. */
export function keepsIdempotencyStore(deployable: DeployableIR, sys: SystemIR): boolean {
  if (dedupesRequests(deployable)) return true;
  return sys.deployables.some((caller) =>
    apiResourceBindings(caller, sys).some((b) => b.server.name === deployable.name),
  );
}

/** True when `deployable` answers a repeat of any caller's write from its key
 *  store, so a client may send one again.  No frozen backend does. */
export function dedupesRequests(deployable: DeployableIR): boolean {
  return (
    SYSTEM_TABLE_PLACEMENT[deployable.platform] === "deployableSchema" &&
    deployable.serves.length > 0 &&
    deployable.dataSourceNames.length > 0
  );
}

/** The answer to a key reused with a different request. */
export const IDEMPOTENCY_MISMATCH_STATUS = 422;
/** The answer while the first request with the key is still running.  Its code
 *  tells a client that repeats a write apart from a refusal of the write itself. */
export const REQUEST_RUNNING = {
  status: 409,
  code: "problem.request-running",
  detail: `a request with this ${EFFECT_KEY_HEADER} is still running`,
  text: "This is still being saved. Try again in a moment.",
} as const;
/** The answer to a key that another caller claimed, told apart the same way. */
export const REQUEST_KEY_TAKEN = {
  status: 403,
  code: "problem.request-key-taken",
  detail: `the ${EFFECT_KEY_HEADER} belongs to another caller`,
  text: "This was first sent by someone else.",
} as const;
/** How long a key is kept. */
export const IDEMPOTENCY_KEY_TTL_HOURS = 24;
/** How long a claim holds its key without being renewed: past it, a retry takes
 *  the key over (the first request's process died). */
export const IDEMPOTENCY_CLAIM_MS = 30_000;
/** How often a running request renews its claim.  A third of the claim, so two
 *  renewals may fail before a live request loses its key. */
export const IDEMPOTENCY_RENEW_MS = IDEMPOTENCY_CLAIM_MS / 3;
/** How often a process drops the keys past their time.  The purge reads the whole
 *  table, so it does not run on each request. */
export const IDEMPOTENCY_PURGE_MS = 10 * 60_000;

/** One column of `_idempotency_key`. */
export interface IdempotencyColumn {
  readonly name: string;
  readonly type: "text" | "uuid" | "int" | "datetime";
  readonly nullable: boolean;
  readonly default?: string;
}

/** The columns of `_idempotency_key`, keyed by `(scope, key)`. */
export const IDEMPOTENCY_COLUMNS: readonly IdempotencyColumn[] = [
  /** A hash of the caller's principal: two users or tenants never share a key. */
  { name: "scope", type: "text", nullable: false },
  { name: "key", type: "text", nullable: false },
  /** The tenant the request worked in; null outside one. */
  { name: TENANT_COLUMN, type: "uuid", nullable: true },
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

/** How long a stored result is kept.  One under a request's key goes with the
 *  key itself: past `IDEMPOTENCY_KEY_TTL_HOURS` the key store takes a repeated
 *  key for a new request.  One under a message's id is kept as long as the
 *  outbox keeps the message (`OUTBOX_RETENTION_DAYS`), so a redelivery finds it;
 *  never for less than a request's. */
export const SEND_RESULT_RETENTION = {
  message: { env: OUTBOX_RETENTION_ENV, defaultDays: OUTBOX_RETENTION_DEFAULT_DAYS },
  otherwiseHours: IDEMPOTENCY_KEY_TTL_HOURS,
} as const;

/** The purge of `_send_result`: `message` and `other` are the backend's
 *  placeholders for the two cutoffs.  A row under no message's id is a request's,
 *  one execution's, or one stored before a base named its kind. */
export function sendResultPurgeSql(message: string, other: string, tables: SystemTables): string {
  return `delete from ${tables.ref("sendResult")} where created_at < case when key like '${effectKeyBasePrefix("message")}%' then ${message} else ${other} end`;
}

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
 *  429 (row 787).
 *
 *  409 `problem.concurrent-write` (`refused-commit.ts`) is final, not retried: the callee
 *  stored nothing, but an outside effect of it may have happened, and no refused commit
 *  is repeated automatically, between deployables either.  A request's caller decides;
 *  a reaction is delivered again by its own rule. */
export function remoteCallRetry(): RemoteCallRetry {
  return { networkErrors: true, serverErrors: true, statuses: [429] };
}
