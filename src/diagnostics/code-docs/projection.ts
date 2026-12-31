// The `projection` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `projection` message family owns (`../messages/projection.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.query-answer-misuse": "13-workflows.md#send",
  "loom.query-send-cycle": "13-workflows.md#send",
  "loom.instance-read-placement": "13-workflows.md#body-vocabulary",
  "loom.instance-read-unpaged": "13-workflows.md#body-vocabulary",
  "loom.instance-read-unobservable": "13-workflows.md#body-vocabulary",
  "loom.projection-skips-read-gate": "../auth.md#read-gates-live-in-the-policy-block",
  "loom.projection-folds-gated-events": "../auth.md#read-gates-live-in-the-policy-block",
  "loom.projection-row-ruled-source": "../auth.md#row-rules-leaving-the-aggregate",
  "loom.projection-fill-invalid":
    "../migrations.md#a-new-folded-projection-states-its-initial-fill--loommigration-projection-fill",
  "loom.projection-read-placement": "13-workflows.md#body-vocabulary",
  "loom.projection-read-unpaged": "13-workflows.md#body-vocabulary",
  "loom.projection-immutable-field": "03-domain-modeling.md#immutable--given-once",
  "loom.projection-param-type": "10-repositories-and-queries.md#projection--the-read-model",
  "loom.projection-read-shape": "13-workflows.md#body-vocabulary",
  // --- src/language/validators/_shared.ts (M-T9.56 drain) -----------------
  "loom.paged-envelope-unknown-member": "04-type-system.md#paged",

  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.paged-param-reserved": "10-repositories-and-queries.md#return-shapes",
  "loom.paged-list-unsupported": "10-repositories-and-queries.md#orderall--the-paged-queryhandler",
  "loom.paged-query-handler-shape":
    "10-repositories-and-queries.md#orderall--the-paged-queryhandler",
  "loom.projection-select-type": "10-repositories-and-queries.md#query-time--from--select-",
  "loom.projection-key-assign": "10-repositories-and-queries.md#folded--key--one-event",
  "loom.projection-accumulate-optional": "10-repositories-and-queries.md#folded--key--one-event",
  "loom.projection-shared-field": "10-repositories-and-queries.md#folded--key--one-event",
  "loom.projection-field-no-start": "10-repositories-and-queries.md#folded--key--one-event",
  "loom.projection-select-reads": "10-repositories-and-queries.md#query-time--from--select-",
  "loom.projection-select-optional": "10-repositories-and-queries.md#query-time--from--select-",
  "loom.projection-select-duration": "04-type-system.md#duration--expression-only",
  "loom.projection-aggregate-arg-not-columnar": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-money-sum-mixed-currency": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-aggregate-arity":
    "10-repositories-and-queries.md#whole-table-aggregation--the-singleton",
  "loom.projection-aggregate-not-numeric":
    "10-repositories-and-queries.md#whole-table-aggregation--the-singleton",
  "loom.projection-aggregate-unordered":
    "10-repositories-and-queries.md#whole-table-aggregation--the-singleton",
  "loom.projection-aggregate-type-mismatch": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-join-key-mismatch": "10-repositories-and-queries.md#query-time--from--select-",
  "loom.projection-groupby-join-invalid": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-groupby-key-not-columnar": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-groupby-keyed-invalid": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-groupby-missing": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-groupby-no-aggregate": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-groupby-select-not-grouped": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-groupby-source-invalid": "10-repositories-and-queries.md#grouped--group-by",
  "loom.projection-select-unknown-field":
    "10-repositories-and-queries.md#shorthand--the-select-less-form",
  "loom.projection-fields-without-select":
    "10-repositories-and-queries.md#shorthand--the-select-less-form",
  "loom.projection-shorthand-nonaggregate":
    "10-repositories-and-queries.md#shorthand--the-select-less-form",
  "loom.projection-columnless-source":
    "10-repositories-and-queries.md#the-source-has-to-have-columns",
  "loom.projection-document-source-capability-filtered":
    "10-repositories-and-queries.md#the-source-has-to-have-columns",
  "loom.projection-mask-invalid":
    "07-invariants-derived-functions.md#mask-unless--field-read-redaction",
  "loom.projection-foreign-source": "10-repositories-and-queries.md#a-source-in-another-context",
  "loom.projection-abstract-source-unsupported":
    "10-repositories-and-queries.md#the-source-has-to-have-columns",
  "loom.projection-cross-context-source-unsupported":
    "10-repositories-and-queries.md#a-source-in-another-context",
};
