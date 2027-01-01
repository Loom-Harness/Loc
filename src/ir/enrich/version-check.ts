// Phase ⑥ write facts — whether a save is checked against a version, and which.
//
// On node EVERY row is checked: each aggregate's root row holds the counter
// (`countsRowVersion`), and a save expects the version its record was loaded at
// (`src/generator/typescript/saved-version.ts`).  The `optimisticallyConcurrent`
// capability, read as `rowVersionGuarded`, decides only whether the client sees
// the version and can send it back.  The frozen backends check only a row whose
// aggregate has the capability.  The rule for a reader of the language:
// docs/language-reference/03-domain-modeling.md "Concurrent saves".
//
// `checksVersion` below is the fact for what the CLIENT takes part in, and for
// the frozen backends the whole answer: its `none` on an aggregate without the
// capability means "no version the client knows", and node still checks that
// save at the loaded version.
//
// A write to a row another request may also be writing has two guards
// (docs/capabilities.md "Two guards, not one"):
//
//   - the THINK-TIME guard: the client sends the version it was looking at as
//     an `If-Match` entity-tag, and a write whose tag is stale is refused 409;
//   - the WRITE-TIME guard: the save is conditioned on the version the saving
//     handle was loaded at (`UPDATE … WHERE version = $expected` for a row, the
//     `(stream_type, stream_id, version)` key for an event stream — RS-41), so
//     two copies that both loaded version N cannot both land.
//
// This module is the one answer, so no emitter decides it.  It is DERIVED, never
// stamped (CLAUDE.md "Derive, don't stamp"): a pure function of the aggregate's
// `optimisticallyConcurrent` capability, its persistence (`persistedAs: eventLog`) and saving shape, and — for a workflow
// or handler body — of the body's effects (`ir/util/effects.ts`).
//
// The rules, per write path:
//
//   create       — `none`.  A fresh row or stream has no loaded version; a
//                  second create of the same id is the primary key's business.
//   operation    — a row with the capability: `if-match` (the client's tag, falling
//                  back to the handle's loaded version when the header is
//                  absent).  An event-sourced stream: `handle` (the stream
//                  version the fold reached; a stream reads no `If-Match`).
//                  Otherwise `none`.
//   destroy      — a row with the capability: `if-match`, like an operation (a stale
//                  tag is 409; with the header absent the delete is checked
//                  against the loaded version).  Otherwise `none`.
//   persist      — a workflow / handler save: `handle` for a row or stream the
//                  body LOADED; `none` for one it CREATED (an insert).  A body
//                  is not a request about one row, so it never reads `If-Match`.
//
// A write that loses its check answers 409, and the CLIENT decides whether to
// retry — with or without `If-Match`.  The server never re-runs domain logic on
// its own: a silent retry would apply a command against state the caller never
// saw.  Owner rulings: https://github.com/Loom-Harness/Loc/issues/3593#issuecomment-6417721869

import { keepsRowsInRuntimeTable } from "../../util/builtin-aggregates.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import type { EffectIR } from "../types/effect-ir.js";
import type { AggregateIR, OperationIR, SavingShape } from "../types/loom-ir.js";
import type { EffectBodyIR } from "../util/effects.js";
import { bodyEffects } from "../util/effects.js";
import { aggregateIsEventSourced } from "../util/resolve-datasource.js";
import { hasSavePreconditions, savePreconditionTokenField } from "../util/save-preconditions.js";
import { aggregateIsVersioned } from "../util/versioned-capability.js";

/** Which version a write path's save is checked against.
 *
 *   - `if-match` — the client's `If-Match` entity-tag; with the header absent,
 *                  the version the handle was loaded at (so the write-time
 *                  guard always runs).  Either way a lost check is a 409 the
 *                  client may retry; the server does not.
 *   - `handle`   — the version the saving handle was loaded at, only.
 *   - `none`     — no version the client takes part in.  Node checks the save of
 *                  a loaded row at its loaded version all the same. */
export type ChecksVersion = "if-match" | "handle" | "none";

/** What the expected version guards: the `version` column of a row (any
 *  saving shape — relational, embedded, document), the next `version` of an
 *  event stream, or the `token` field a save-time precondition compares
 *  against the stored row. */
export type VersionGuard = "row-version" | "stream-version" | "save-precondition";

/** The store a write lands in: a saving shape, or the event log. */
export type WriteStore = SavingShape | "eventLog";

/** Why a write path checks nothing. */
export type UncheckedReason =
  /** The write inserts a row / starts a stream — no version was loaded. */
  | "insert"
  /** The client sees no version (no `optimisticallyConcurrent`, not a stream). */
  | "unversioned"
  /** A delete of an aggregate whose client sees no version, or of a stream. */
  | "destroy";

/** One write path's concurrency contract. */
export type VersionCheck =
  | {
      checksVersion: Exclude<ChecksVersion, "none">;
      guard: VersionGuard;
      store: WriteStore;
      /** The field the expected value is read from and compared with: the
       *  precondition's `token` field.  Absent for the row-version guard (its
       *  field is the built-in counter) and for a stream. */
      field?: string;
    }
  | { checksVersion: "none"; reason: UncheckedReason; store: WriteStore };

/** A write path of an aggregate. */
export type WritePath =
  | { kind: "create"; op: OperationIR }
  | { kind: "operation"; op: OperationIR }
  | { kind: "destroy"; op: OperationIR };

/** The store an aggregate's writes land in.  `agg.savingShape` is the header's
 *  `shape:`; a per-binding override reaches the same three row shapes, all of
 *  which carry the same `version` column, so the guard does not depend on it. */
function writeStoreFor(agg: AggregateIR): WriteStore {
  return aggregateIsEventSourced(agg) ? "eventLog" : (agg.savingShape ?? "relational");
}

/** The guard a loaded handle's save runs, or undefined when the aggregate has
 *  no version to guard. */
function saveGuardFor(agg: AggregateIR): VersionGuard | undefined {
  if (aggregateIsEventSourced(agg)) return "stream-version";
  // Transitional: an aggregate declaring save-time preconditions has its
  // guarded write owned by the plan fact, so the name-gated `versioned` guard
  // steps aside on it even while the aggregate still carries the tag.
  if (hasSavePreconditions(agg)) return "save-precondition";
  if (aggregateIsVersioned(agg)) return "row-version";
  return undefined;
}

/** The `token` field a save-precondition write carries as `If-Match`, when the
 *  aggregate's preconditions read one. */
function preconditionTokenName(agg: AggregateIR): string | undefined {
  return savePreconditionTokenField(agg)?.name;
}

/** The contract of a guarded write that carries a client-echoed version: the
 *  `if-match` tag when the guard has a field to echo, else unchecked. */
function ifMatchCheck(agg: AggregateIR, guard: VersionGuard, store: WriteStore): VersionCheck {
  if (guard !== "save-precondition") return { checksVersion: "if-match", guard, store };
  const field = preconditionTokenName(agg);
  return field
    ? { checksVersion: "if-match", guard, store, field }
    : { checksVersion: "none", reason: "unversioned", store };
}

/** True when the client sees the version of the row and can send it: the
 *  repository's save takes an expected version.  On a frozen backend it also
 *  says whether the row has the counter and its save is checked at all; on node
 *  that is `countsRowVersion`.  False for an event stream (guarded by its own key). */
export function rowVersionGuarded(agg: AggregateIR): boolean {
  return saveGuardFor(agg) === "row-version";
}

/** True when the row of `agg` holds the version counter on a target that counts
 *  every save (node): each aggregate with a row of its own.  An event stream is
 *  guarded by its stream version, and a built-in kept in a table of the runtime
 *  has no row Loom saves.  Whether the client sees the counter is
 *  `rowVersionGuarded`. */
export function countsRowVersion(agg: AggregateIR): boolean {
  return !aggregateIsEventSourced(agg) && !keepsRowsInRuntimeTable(agg);
}

/** The contract of a `create` route: an insert, never checked. */
export function createVersionCheck(agg: AggregateIR): VersionCheck {
  return { checksVersion: "none", reason: "insert", store: writeStoreFor(agg) };
}

/** The contract of a named-operation route (void or returning, extern or
 *  not, audited / provenanced or not — the operation's shape does not change
 *  which version its save is checked against). */
export function operationVersionCheck(agg: AggregateIR, _op?: OperationIR): VersionCheck {
  const store = writeStoreFor(agg);
  const guard = saveGuardFor(agg);
  if (guard === "stream-version") return { checksVersion: "handle", guard, store };
  if (guard === "row-version" || guard === "save-precondition")
    return ifMatchCheck(agg, guard, store);
  return { checksVersion: "none", reason: "unversioned", store };
}

/** The contract of the canonical `destroy` route: a `versioned` row reads
 *  `If-Match` like a named operation; anything else is unchecked. */
export function destroyVersionCheck(agg: AggregateIR): VersionCheck {
  const store = writeStoreFor(agg);
  const guard = saveGuardFor(agg);
  if (guard === "row-version" || guard === "save-precondition") {
    const check = ifMatchCheck(agg, guard, store);
    if (check.checksVersion !== "none") return check;
  }
  return { checksVersion: "none", reason: "destroy", store };
}

/** The field a write path's expected version is read from and compared with:
 *  the precondition's `token` field, else the built-in row counter. */
export function versionCheckField(check: VersionCheck): string {
  return check.checksVersion !== "none" && check.field ? check.field : ROW_VERSION_FIELD;
}

/** Every route write path of an aggregate, each with its contract, in
 *  declaration order: creates, operations, destroys. */
export function writePathsFor(agg: AggregateIR): { path: WritePath; check: VersionCheck }[] {
  return [
    ...(agg.creates ?? []).map((op) => ({
      path: { kind: "create", op } as const,
      check: createVersionCheck(agg),
    })),
    ...agg.operations.map((op) => ({
      path: { kind: "operation", op } as const,
      check: operationVersionCheck(agg, op),
    })),
    ...(agg.destroys ?? []).map((op) => ({
      path: { kind: "destroy", op } as const,
      check: destroyVersionCheck(agg),
    })),
  ];
}

/** True when a route reads the client's `If-Match` for this path. */
export function readsIfMatch(check: VersionCheck): boolean {
  return check.checksVersion === "if-match";
}

/** True when some write path of the aggregate can lose a version check — the
 *  aggregate's routes need the concurrency-conflict (409) arm. */
export function aggregateCanConflict(agg: AggregateIR): boolean {
  const guard = saveGuardFor(agg);
  return guard !== undefined && guard !== "save-precondition";
}

/** True when some aggregate's route reads `If-Match` — the project needs the
 *  entity-tag parser. */
export function anyRouteReadsIfMatch(aggs: readonly AggregateIR[]): boolean {
  return aggs.some(
    (a) => readsIfMatch(operationVersionCheck(a)) || readsIfMatch(destroyVersionCheck(a)),
  );
}

/** The contract of one derived save in a workflow / handler body: `handle`
 *  for a value the body loaded, `none` for one it created. */
function persistVersionCheck(
  persist: Extract<EffectIR, { kind: "persist" }>,
  effects: readonly EffectIR[],
  aggregates: ReadonlyMap<string, AggregateIR>,
): VersionCheck {
  const agg = aggregates.get(persist.aggName);
  const store: WriteStore = agg ? writeStoreFor(agg) : "relational";
  const created = effects.some((e) => e.kind === "create" && e.binds === persist.name);
  if (created) return { checksVersion: "none", reason: "insert", store };
  const guard = agg ? saveGuardFor(agg) : undefined;
  if (!guard) return { checksVersion: "none", reason: "unversioned", store };
  return { checksVersion: "handle", guard, store };
}

/** Every derived save of a body with its contract, in program order. */
export function bodySaveChecks(
  body: EffectBodyIR,
  aggregates: ReadonlyMap<string, AggregateIR>,
): { persist: Extract<EffectIR, { kind: "persist" }>; check: VersionCheck }[] {
  // The saves and the create / load bindings are structural; a callee's declared
  // mutations add no save, so no resolver is needed here.
  const effects = bodyEffects(body, undefined);
  return effects
    .filter((e): e is Extract<EffectIR, { kind: "persist" }> => e.kind === "persist")
    .map((persist) => ({ persist, check: persistVersionCheck(persist, effects, aggregates) }));
}
