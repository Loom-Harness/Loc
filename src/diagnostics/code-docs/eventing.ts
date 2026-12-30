// The `eventing` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `eventing` message family owns (`../messages/eventing.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.settle-placement": "18-testing.md#settle--waiting-for-listeners",
  "loom.settle-send-verb": "18-testing.md#settle--waiting-for-listeners",
  "loom.settle-park-subject": "18-testing.md#settle--waiting-for-listeners",
  "loom.settle-fail-send-unknown": "18-testing.md#settle--waiting-for-listeners",
  // --- src/language/validators/match.ts (M-T9.56 drain) --------------------
  "loom.integration-repository-call": "18-testing.md#context-integration-tests",

  // --- src/ir/validate/checks/backend-syntax-checks.ts --------------------
  "loom.emit-unknown-field": "06-behavior-and-statements.md#let--emit",

  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.emit-field-type": "06-behavior-and-statements.md#let--emit",
  "loom.emit-field-missing": "06-behavior-and-statements.md#let--emit",
  "loom.applier-field-no-start":
    "06-behavior-and-statements.md#applye-event--the-event-sourcing-fold",
  "loom.applier-stmt-invalid":
    "06-behavior-and-statements.md#applye-event--the-event-sourcing-fold",
  "loom.applier-on-non-event-sourced":
    "06-behavior-and-statements.md#applye-event--the-event-sourcing-fold",
  "loom.listener-letters-unlisted": "10-repositories-and-queries.md#the-built-in-deadletter",
  "loom.listener-at-most-once": "13-workflows.md#one-event--the-event-reactor",
  "loom.event-key-optional": "13-workflows.md#one-event--the-event-reactor",
  "loom.correlation-type-mismatch": "13-workflows.md#one-event--the-event-reactor",
  "loom.correlation-uninferrable": "13-workflows.md#one-event--the-event-reactor",
  "loom.correlation-field-ambiguous": "13-workflows.md#workflow--state",
  "loom.channel-consumer-unwired": "../channels.md#listing-errors",
  "loom.channel-internal-event": "14-apis-storage-resources-channels.md#channel--channelsource",
  "loom.channel-two-brokers": "../channels.md#listing-errors",
  "loom.channel-duplicate-carrier": "../channels.md#listing-errors",
  "loom.channel-producer-unlisted": "../channels.md#listing-errors",
  "loom.channel-retention-missing": "14-apis-storage-resources-channels.md#channel--channelsource",
  "loom.channel-pair-invalid": "14-apis-storage-resources-channels.md#channel--channelsource",
  "loom.channel-key-missing-field": "14-apis-storage-resources-channels.md#channel--channelsource",
  "loom.channelsource-ambiguous":
    "14-apis-storage-resources-channels.md#wiring-a-binding-onto-a-deployable",
  "loom.channelsource-incompatible":
    "14-apis-storage-resources-channels.md#transport-compatibility",
  "loom.relay-target-not-subscribed":
    "14-apis-storage-resources-channels.md#transport-compatibility",

  // --- the event-stream read (src/language/validators/event-stream.ts,
  //     type-positions.ts, src/ir/validate/checks/event-stream-checks.ts) ---
  "loom.event-default-unstored":
    "../migrations.md#a-stored-event-changes-only-compatibly--loommigration-stored-event",
  "loom.event-default-not-constant":
    "../migrations.md#a-stored-event-changes-only-compatibly--loommigration-stored-event",
  "loom.event-stream-name-reserved":
    "10-repositories-and-queries.md#eventsid--an-event-sourced-rows-stream",
  "loom.event-stream-field-reserved":
    "10-repositories-and-queries.md#eventsid--an-event-sourced-rows-stream",
  "loom.event-stream-position":
    "10-repositories-and-queries.md#eventsid--an-event-sourced-rows-stream",
  "loom.event-stream-read-placement":
    "10-repositories-and-queries.md#eventsid--an-event-sourced-rows-stream",
  "loom.event-stream-not-event-sourced":
    "10-repositories-and-queries.md#eventsid--an-event-sourced-rows-stream",
  "loom.reactor-without-starter": "13-workflows.md#one-event--the-event-reactor",
  "loom.reactor-cause-claim": "17-auth.md#reactors--the-system-principal-currentuserissystem",
  "loom.reactor-gate-unsatisfiable":
    "17-auth.md#reactors--the-system-principal-currentuserissystem",
};
