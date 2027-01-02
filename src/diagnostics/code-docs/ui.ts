// The `ui` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `ui` message family owns (`../messages/ui.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.ui-slot-type": "16-ui-walker-primitives.md#arity-argument-and-placement-gates",
  "loom.component-missing-arg": "15-ui-pages-structure.md#component--reusable-region-tree",
  "loom.ui-type-not-served": "02-systems-and-topology.md#foreign-names",
  "loom.ui-target-unknown":
    "16-ui-walker-primitives.md#the-form-family--createform-operationform-workflowform-destroyform",
  "loom.ui-tenant-switch-source": "15-ui-pages-structure.md#the-tenant-switcher",
  "loom.ui-tenant-switch-conflict": "15-ui-pages-structure.md#the-tenant-switcher",
  "loom.ui-tenant-switch-path-tenant": "15-ui-pages-structure.md#the-tenant-switcher",
  "loom.ui-call-api-shaped": "16-ui-walker-primitives.md#queryview--async-data-branching",
  "loom.ui-listener-row-ruled-field": "15-ui-pages-structure.md#live-events--on-contextevent",
  "loom.ui-listener-visitor-field": "15-ui-pages-structure.md#live-events--on-contextevent",
  "loom.ui-listener-internal-event": "15-ui-pages-structure.md#live-events--on-contextevent",
  "loom.ui-listener-not-read-model": "15-ui-pages-structure.md#live-events--on-contextevent",
  "loom.ui-listener-uncarried": "15-ui-pages-structure.md#live-events--on-contextevent",
  "loom.ui-event-single-replica": "../channels.md#browser-listeners-across-replicas",
  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.component-unknown-arg": "15-ui-pages-structure.md#component--reusable-region-tree",
  "loom.component-missing-body": "15-ui-pages-structure.md#component--reusable-region-tree",
  "loom.ui-body-statement-kind": "15-ui-pages-structure.md#state--derived--action",
  "loom.ui-listener-tagged-field": "15-ui-pages-structure.md#state--derived--action",
  "loom.ui-effect-in-body": "15-ui-pages-structure.md#state--derived--action",
  "loom.ui-assign-not-state": "15-ui-pages-structure.md#state--derived--action",
  "loom.ui-find-call-arity": "15-ui-pages-structure.md#queryview--page-parameters",
  "loom.ui-body-feature-unsupported": "15-ui-pages-structure.md#state--derived--action",
  "loom.ui-page-route-collision": "15-ui-pages-structure.md#page--route-title-body",
  "loom.ui-several-frameworks": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-framework-unhostable": "15-ui-pages-structure.md#ui-block--deployable-binding",

  // --- src/language/validators/ui.ts (M-T9.56 drain) -----------------------
  "loom.ui-page-duplicate": "15-ui-pages-structure.md#page--route-title-body",
  "loom.ui-function-duplicate": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-api-aggregate-unknown": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-api-operation-unknown": "15-ui-pages-structure.md#ui-block--deployable-binding",

  // --- src/language/validators/deployable.ts (M-T9.56 drain) ---------------
  "loom.ui-binding-missing": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-binding-unused": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-binding-source-not-target": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-binding-duplicate": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-binding-unknown-source": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-binding-source-not-serving": "15-ui-pages-structure.md#ui-block--deployable-binding",

  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  "loom.ui-aggregate-unserved": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.ui-instance-view-of": "16-ui-walker-primitives.md#instanceview--a-workflow-instances-state",
  "loom.ui-control-binding": "16-ui-walker-primitives.md#filterbar--the-filters-of-a-list",
  "loom.ui-read-api-shaped": "16-ui-walker-primitives.md#queryview--async-data-branching",
  "loom.ui-read-unresolved": "16-ui-walker-primitives.md#queryview--async-data-branching",
  "loom.bindable-input-value-arg":
    "16-ui-walker-primitives.md#the-form-family--createform-operationform-workflowform-destroyform",
  "loom.component-children-unsupported": "16-ui-walker-primitives.md#slot",
  "loom.markup-primitive-in-collection-lambda":
    "16-ui-walker-primitives.md#for--list-comprehension",
  "loom.button-icon-unknown": "16-ui-walker-primitives.md#button-icons",
  "loom.ui-gate-expr-unsupported": "15-ui-pages-structure.md#page--route-title-body",
  "loom.ui-this-unbound": "15-ui-pages-structure.md#page--route-title-body",
  "loom.component-shadows-stdlib": "15-ui-pages-structure.md#component--reusable-region-tree",
  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  // Ruling D1 — reactors run as the system principal.
  // The target-agnostic `match await` subject gate (audit F66) — the reference
  // section that spells the one supported shape.
  "loom.async-effect-subject-unsupported":
    "15-ui-pages-structure.md#effect-markers-and-match-await",
};
