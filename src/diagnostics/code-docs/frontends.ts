// The `frontends` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `frontends` message family owns (`../messages/frontends.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.feliz-deployable-missing-ui": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.flutter-deployable-missing-ui": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.web-deployable-missing-ui": "15-ui-pages-structure.md#ui-block--deployable-binding",
  "loom.flutter-action-statement-unsupported": "15-ui-pages-structure.md#state--derived--action",
  "loom.flutter-action-body-unsupported": "15-ui-pages-structure.md#state--derived--action",
  "loom.heex-handler-name-collision": "15-ui-pages-structure.md#state--derived--action",
  "loom.heex-stateful-component-reused": "15-ui-pages-structure.md#component--reusable-region-tree",
  "loom.frontend-prop-type-unsupported": "15-ui-pages-structure.md#component--reusable-region-tree",

  // --- src/language/validators/deployable.ts (M-T9.56 drain) ---------------
  "loom.frontend-targets-missing": "02-systems-and-topology.md#frontend-platforms--targets",
  "loom.frontend-targets-invalid": "02-systems-and-topology.md#frontend-platforms--targets",
  "loom.frontend-contexts-ignored": "02-systems-and-topology.md#frontend-platforms--targets",

  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------

  "loom.frame-duplicate": "15-ui-pages-structure.md#frames",
  "loom.frame-local-state": "15-ui-pages-structure.md#frames",
  "loom.frame-value": "15-ui-pages-structure.md#frames",
  "loom.frame-misplaced": "15-ui-pages-structure.md#frames",
  "loom.frame-banner-field": "15-ui-pages-structure.md#frames",
  "loom.frame-not-found-area": "15-ui-pages-structure.md#frames",
  "loom.frame-subframe-ui": "15-ui-pages-structure.md#sub-frames",
  "loom.frame-subframe-value": "15-ui-pages-structure.md#sub-frames",
  "loom.frame-subframe-with-frame": "15-ui-pages-structure.md#sub-frames",
  "loom.frame-subframe-region": "15-ui-pages-structure.md#sub-frames",
};
