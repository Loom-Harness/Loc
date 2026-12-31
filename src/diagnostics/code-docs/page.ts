// The `page` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `page` message family owns (`../messages/page.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.page-navigate-unknown": "15-ui-pages-structure.md#state--derived--action",
  // --- src/language/validators/ui.ts (M-T9.56 drain) -----------------------
  "loom.theme-property-unknown": "02-systems-and-topology.md#theme",
  "loom.theme-property-duplicate": "02-systems-and-topology.md#theme",
  "loom.theme-color-invalid": "02-systems-and-topology.md#theme",
  "loom.theme-radius-invalid": "02-systems-and-topology.md#theme",
  "loom.theme-color-scheme-invalid": "02-systems-and-topology.md#theme",
  "loom.theme-token-unsupported": "02-systems-and-topology.md#theme",
  "loom.theme-font-unbundleable": "02-systems-and-topology.md#theme",
  "loom.page-property-duplicate": "15-ui-pages-structure.md#page--route-title-body",
  "loom.table-key-invalid": "16-ui-walker-primitives.md#table-column-and-datagrid",
  "loom.datagrid-paged-read": "../page-metamodel.md#91-datagrid--the-interactive-grid",
  "loom.table-paged-read": "../page-metamodel.md#a-table-over-a-paged-read-declares-its-pager",
  "loom.page-metadata-misplaced": "15-ui-pages-structure.md#page--route-title-body",
  "loom.page-unlinked": "15-ui-pages-structure.md#frames",

  // --- src/language/validators/deployable.ts (M-T9.56 drain) ---------------
  "loom.design-pack-ignored": "02-systems-and-topology.md#design-packs",
  "loom.design-theme-unknown": "02-systems-and-topology.md#design-packs",
  "loom.design-pack-custom-unchecked": "02-systems-and-topology.md#design-packs",
  "loom.design-pack-invalid": "../design-packs.md#2-the-packjson-manifest",
  "loom.design-required": "02-systems-and-topology.md#design-packs",
  "loom.design-pack-unknown": "02-systems-and-topology.md#design-packs",
  "loom.design-pack-version-unknown": "02-systems-and-topology.md#design-packs",
  "loom.design-pack-format-mismatch": "02-systems-and-topology.md#design-packs",
  "loom.model-text-unresolved": "02-systems-and-topology.md#model-text-label-and-plural",
  "loom.model-text-implicit-ambiguous": "02-systems-and-topology.md#model-text-label-and-plural",
  "loom.model-text-plural-member": "02-systems-and-topology.md#model-text-label-and-plural",
  "loom.model-text-outside-ui": "02-systems-and-topology.md#model-text-label-and-plural",
  "loom.model-text-in-template": "02-systems-and-topology.md#model-text-label-and-plural",

  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  "loom.dropdown-arg-missing": "16-ui-walker-primitives.md#dropdown--a-menu-button",
  "loom.dropdown-no-items": "16-ui-walker-primitives.md#dropdown--a-menu-button",
  "loom.dropdown-empty-needs-for": "16-ui-walker-primitives.md#dropdown--a-menu-button",
  "loom.chart-accessor-not-field":
    "16-ui-walker-primitives.md#chart--grouped-projection-series-every-frontend",
  "loom.chart-of-not-grouped":
    "16-ui-walker-primitives.md#chart--grouped-projection-series-every-frontend",
  "loom.page-form-locals-unsupported":
    "16-ui-walker-primitives.md#the-form-family--createform-operationform-workflowform-destroyform",
  "loom.destroy-form-of-unresolved":
    "16-ui-walker-primitives.md#the-form-family--createform-operationform-workflowform-destroyform",
  // The body-walker give-up codes (M-T9.55).  The first four are argument /
  // reference / expression refusals — the chapter's own gate section lists the
  // sibling `loom.page-primitive-*` codes — and the fifth is a porting gap, so
  // it anchors on the per-target table instead.
  "loom.page-primitive-arg-missing":
    "16-ui-walker-primitives.md#arity-argument-and-placement-gates",
  "loom.page-primitive-arg-invalid":
    "16-ui-walker-primitives.md#arity-argument-and-placement-gates",
  "loom.page-ref-unreachable": "16-ui-walker-primitives.md#arity-argument-and-placement-gates",
  "loom.page-record-optional": "16-ui-walker-primitives.md#arity-argument-and-placement-gates",
  "loom.page-expr-unrenderable": "16-ui-walker-primitives.md#the-dispatch-model",
  "loom.page-element-parentheses": "16-ui-walker-primitives.md#arity-argument-and-placement-gates",
  "loom.page-route-invalid": "15-ui-pages-structure.md#page--route-title-body",
  "loom.page-missing-body": "15-ui-pages-structure.md#page--route-title-body",
  "loom.page-missing-route": "15-ui-pages-structure.md#page--route-title-body",
  "loom.page-route-params": "15-ui-pages-structure.md#page--route-title-body",
  "loom.page-primitive-arg-form": "16-ui-walker-primitives.md#arity-argument-and-placement-gates",
  // The VALUE twin of `loom.page-primitive-unknown-arg`, which anchors on the
  // gate section above.  This one gets its own subsection, because the
  // vocabulary it enforces is the part a reader needs.
  "loom.page-primitive-unknown-arg-value":
    "16-ui-walker-primitives.md#closed-vocabulary-argument-values",
  "loom.page-macro-name-taken": "22-macros.md#validation-gates",
  "loom.page-macro-place": "22-macros.md#columns-fields-and-cards--inside-a-page-body",
  "loom.page-macro-argument": "22-macros.md#columns-fields-and-cards--inside-a-page-body",
  "loom.page-macro-of-unknown": "22-macros.md#columns-fields-and-cards--inside-a-page-body",
  "loom.page-macro-except": "22-macros.md#columns-fields-and-cards--inside-a-page-body",
  "loom.page-macro-no-list": "22-macros.md#actions--inside-a-page-body",
  "loom.pages-no-new-page": "22-macros.md#pagesof-api-and-home--ui",
  "loom.page-primitive-target-gap": "16-ui-walker-primitives.md#per-target-honest-gates",
  "loom.page-gate-not-client-evaluable": "17-auth.md#requires--the-authorization-gate-http-403",
};
