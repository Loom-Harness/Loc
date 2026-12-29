// ---------------------------------------------------------------------------
// The wire-differential waiver registry (M-T9.11 slice c).
//
// Every entry is a KNOWN, REVIEWED divergence between a backend and the
// canonical wire golden — the exact shape of the corpus `COMPILE_SKIP` maps and
// the M-T9.8 allowlist ratchet: a gap is a line of code someone signed, with a
// reason and a named exit, never a silent filter.
//
// Rules for adding one:
//   1. First decide WHO IS RIGHT — the golden is an oracle, not a vote.  If the
//      GOLDEN is wrong, fix the golden (rebaseline with LOOM_WIRE_UPDATE=1) and
//      open a bug on the backend that was accidentally the reference.
//   2. `reason` MUST name the RS-rule (`RS-n`, docs/conformance-semantics.md)
//      or the mission/PR that closes it.  `wire-record.test.ts` enforces this.
//   3. Scope as narrowly as the divergence: list the exact backends, add
//      `cases`/`request`/`kinds` when you know them, and prefer an exact `path`
//      over `**.` or `**`.
//
// The registry RATCHETS DOWN: a waiver that stops matching fails the gate as
// stale (see `staleWaivers`), so a fixed backend must delete its waiver in the
// same PR.  The list is meant to shrink to nothing.
//
// HISTORY — and the current state.  The list was empty from the RS-13/RS-14
// fixes until 2026-07-30, when the M-T9.11 coverage expansion (5 shared systems
// -> the corpus feature cases) found three java divergences no gate had reached.
// The RS-20 pair (java's `version` counting Hibernate ROW DIRTINESS instead of
// persisted commands) held five waivers here until the java repository save was
// made to drive the counter explicitly with a guarded `where version =
// :expected` bump; all five were deleted with that fix.  The last four — one
// RS-18 (elixir's crud update ran a changeset, so a provenanced field kept
// the PREVIOUS write's lineage) and three M-T6.20 (elixir's named
// `precondition` answered the domain-floor 422 instead of the wire-validation
// `errors[]` shape) — went the same way: the elixir repository update now
// re-captures each provenanced write site off the applied changeset, and a
// wire-translatable named precondition denies with `{:validation_failed,
// errors}` rendered through the shared `errors[]` 422 sender.
//
// That drain took the registry back to empty on 2026-08-16, except for one
// entry that landed the same day — #2563, .NET backing a wire `decimal` with
// `System.Decimal` and so truncating a projection `avg` to ~15 significant
// digits.  That is now fixed too (the RESPONSE field is a `double`, the
// float64 the other four backends send), so the registry is EMPTY again.
//
// Empty is the target state, not a milestone: a new divergence is a BUG to fix
// on the diverging backend first, and a waiver only when fixing it is a mission
// of its own with a named exit.
// ---------------------------------------------------------------------------

import type { WireWaiver } from "./wire-record.js";

/** The legs of the frozen backends. */
const FROZEN_LEGS: readonly string[] = ["dotnet", "dapper", "java", "python", "elixir"];

// 2026-10-11 — #3224 armed `transactional-workflow-event-rollback` on the
// Dapper and python legs, the first golden to record an optimistic-concurrency
// 409 off a non-node backend.  Status, `title` and `type` agree; only the `detail`
// sentence differs (node names the aggregate + id, the other four answer one
// fixed sentence).  M-T6.91 rules the canonical sentence and deletes this.
// `elixir` joined with M-T6.92, which turned its 500 into the same 409.
export const WIRE_WAIVERS: readonly WireWaiver[] = [
  {
    backends: ["dotnet", "dapper", "java", "python", "elixir"],
    cases: ["workflow-expected-failure"],
    path: "$[*].action",
    kinds: ["value"],
    reason:
      "#7821 — a row a workflow wrote is recorded under the workflow's command on the reference and under the operation's name on a frozen backend",
  },
  // An operation body that breaks its aggregate's invariant is a bug: node
  // answers 500 and names no rule, a frozen backend the domain-floor 422.
  ...(
    [
      ["domain-floor-messages", "POST /api/accounts/*/overdraw", FROZEN_LEGS],
      ["domain-floor-messages", "POST /api/accounts/*/deposit", FROZEN_LEGS],
      ["event-sourcing", "POST /api/accounts/*/deposit", FROZEN_LEGS],
      ["op-persist-field-invariant", "POST /api/counters/*/set_qty", FROZEN_LEGS],
      ["op-persist-field-invariant", "POST /api/counters/*/rename", FROZEN_LEGS],
      // The other frozen backends do not pass this case (#4662), so nothing
      // of theirs is compared.
      ["returning-op-invariants", "POST /api/counters/*/shrink", ["elixir"]],
      ["returning-op-invariants", "POST /api/counters/*/shrink_and_read", ["elixir"]],
    ] as const
  ).map(
    ([id, request, backends]): WireWaiver => ({
      backends,
      cases: [id],
      request,
      path: "**",
      reason:
        "#8638 — RS-15: a frozen backend answers 422 when an operation body breaks an invariant",
    }),
  ),
  // MikroORM's outbox holds one row per event, not one per listener, so a parked
  // row names no destination.  Everything else of the dead letter agrees.
  ...(
    [
      [
        "$.parked[*].destination",
        ["hidden-dead-letter", "dead-letters-two-contexts", "dead-letter-error", "shared-names"],
      ],
      [
        "$.items[*].destination",
        ["hidden-dead-letter", "dead-letters-two-contexts", "shared-names"],
      ],
      ["$.destination", ["dead-letters-two-contexts", "shared-names"]],
    ] as const
  ).map(
    ([path, cases]): WireWaiver => ({
      backends: ["mikroorm"],
      cases,
      path,
      kinds: ["type-mismatch"],
      reason:
        "#6867 — the MikroORM outbox keeps one row per event, so a parked row has no destination",
    }),
  ),
  // Drizzle's error of a failed query names the statement, MikroORM's does not.
  // Both name the constraint, which the fixture asserts.
  {
    backends: ["mikroorm"],
    cases: ["dead-letter-error"],
    request: "POST /__test/settle",
    path: "$.parked[*].error",
    kinds: ["value"],
    reason: "#6867 — the two adapters word a failed query differently in a dead letter's error",
  },
  // java's workflow route answers a send's still-referenced delete with the
  // generic subject ("This resource …"): the integrity advice that catches it
  // knows no aggregate.  Status, `title`, `type` and `code` agree; node names
  // the deleted aggregate.  Frozen target.
  {
    backends: ["java"],
    cases: ["referenced-delete-scaffolded"],
    request: "POST /api/workflows/clearing",
    path: "$.detail",
    kinds: ["value"],
    reason:
      "#6891 — java's workflow route names no aggregate in a still-referenced delete's detail (`This resource is still referenced …`); node serves `<Aggregate> is still referenced …`",
  },
  // 2026-10-25 — #3595 booted `projection-valueobject-row` on elixir for the
  // first time: the read model round-trips, but a nested value object's keys
  // reach the wire in their column spelling (`at_time`), not camelCase (RS-1).
  ...(["**.atTime", "**.at_time"] as const).flatMap((path) =>
    (["GET /api/projections/order_board", "GET /api/projections/order_board/*"] as const).map(
      (request): WireWaiver => ({
        backends: ["elixir"],
        cases: ["projection-valueobject-row"],
        request,
        path,
        kinds: ["key-set"],
        reason:
          "#4023 — RS-1: a value object nested in a folded projection's read model keeps its snake_case leaf keys on elixir",
      }),
    ),
  ),
  // The .NET request validator applies a value object's invariant one level
  // deep, so a breach inside a VO nested in a VO reaches the domain constructor
  // and answers its domain-error 422 (no `errors[]` pointer) instead of the
  // field-validation one.  Status agrees.
  ...(["$.title", "$.detail", "$.errors[*].pointer"] as const).map(
    (path): WireWaiver => ({
      backends: ["dotnet", "dapper"],
      cases: ["vo-root-kernel"],
      request: "POST /api/shipments",
      path,
      kinds: ["value"],
      reason:
        "#4215 — a nested value object's invariant is not checked by the .NET request validator; the 422 comes from the domain",
    }),
  ),
  // The same domain 422 carries the rule's own code (and the values it read as
  // `params`) on the body, where the field-validation one says
  // `problem.field-invalid` with the rule's code only on its `errors[]` entry.
  ...(["$.code", "$.params"] as const).map(
    (path): WireWaiver => ({
      backends: ["dotnet", "dapper"],
      cases: ["vo-root-kernel"],
      request: "POST /api/shipments",
      path,
      kinds: ["value", "key-set"],
      reason:
        "#4215 — a nested value object's invariant is not checked by the .NET request validator; the domain 422 names the rule's code on the body",
    }),
  ),
];
