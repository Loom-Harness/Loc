// The `workflow` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `workflow` message family owns (`../messages/workflow.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.rate-limit-placement": "13-workflows.md#rate-limits",
  "loom.rate-limit-never-counted": "13-workflows.md#rate-limits",
  "loom.rate-limit-invalid": "13-workflows.md#rate-limits",
  "loom.command-sensitive-result":
    "07-invariants-derived-functions.md#mask-unless--field-read-redaction",
  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.workflow-load-array-unsupported": "13-workflows.md#body-vocabulary",
  "loom.workflow-cross-context-repository": "13-workflows.md#body-vocabulary",
  "loom.workflow-remove-without-destroy": "13-workflows.md#body-vocabulary",
  "loom.workflow-private-operation": "13-workflows.md#body-vocabulary",
  "loom.workflow-unrecognised-statement": "13-workflows.md#body-vocabulary",
  "loom.workflow-steps-later-version": "13-workflows.md#send",
  "loom.workflow-send-placement": "13-workflows.md#send",
  "loom.workflow-send-record": "13-workflows.md#send",
  "loom.workflow-send-handler": "13-workflows.md#send",
  "loom.workflow-send-result-unmatched": "13-workflows.md#send",
  "loom.workflow-step-cross-storage": "13-workflows.md#send",
  "loom.workflow-send-outbox-unsupported": "13-workflows.md#send",
  "loom.workflow-inline-repository-call": "13-workflows.md#body-vocabulary",
  "loom.workflow-return-no-caller": "13-workflows.md#returning-a-result",
  "loom.workflow-return-not-last": "13-workflows.md#returning-a-result",
  "loom.workflow-return-untyped": "13-workflows.md#returning-a-result",
  "loom.workflow-return-missing": "13-workflows.md#returning-a-result",
  "loom.workflow-return-type-mismatch": "13-workflows.md#returning-a-result",
  "loom.workflow-return-type-unsupported": "13-workflows.md#returning-a-result",
  "loom.workflow-return-event-sourced": "13-workflows.md#returning-a-result",
  "loom.workflow-return-this-uncorrelated": "13-workflows.md#returning-a-result",
  "loom.canonical-create-duplicate-workflow": "13-workflows.md#create--starters",
  "loom.workflow-param-unused": "13-workflows.md#create--starters",
  "loom.workflow-applier-on-non-event-sourced": "13-workflows.md#create--starters",
  // M-T5.34.  The missing-starter ruling documents against the reactor section
  // (that is the member whose behaviour is inert without a starter); the
  // command-side correlation ruling belongs to the
  // starters section that declares that member.
  "loom.workflow-changes-aggregate": "13-workflows.md#body-vocabulary",
  "loom.workflow-send-isolation": "13-workflows.md#transactional--isolation",
  "loom.workflow-correlation-required": "13-workflows.md#workflow--state",
  "loom.workflow-event-create-without-by": "13-workflows.md#one-event--the-event-reactor",
  "loom.workflow-create-correlation-unsupplied": "13-workflows.md#workflow--state",
  "loom.workflow-create-event-param": "13-workflows.md#create--starters",
  "loom.workflow-create-position": "13-workflows.md#body-vocabulary",
  "loom.workflow-uncorrelated-state-write": "13-workflows.md#workflow--state",
  "loom.workflow-explicit-save": "13-workflows.md#body-vocabulary",
  "loom.workflow-uncorrelated-state-read": "13-workflows.md#workflow--state",
  "loom.workflow-mutation-unsaved": "13-workflows.md#body-vocabulary",
  "loom.workflow-mutation-result-unmatched": "13-workflows.md#matching-a-mutating-calls-result",

  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  // Ruling D1 — reactors run as the system principal.
  // The target-agnostic `match await` subject gate (audit F66) — the reference
  // section that spells the one supported shape.
  "loom.async-effect-subject-unsupported":
    "15-ui-pages-structure.md#effect-markers-and-match-await",
  "loom.workflow-state-mask":
    "07-invariants-derived-functions.md#mask-unless--field-read-redaction",
};
