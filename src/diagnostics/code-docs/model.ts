// The `model` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `model` message family owns (`../messages/model.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.unconstructible-server-field":
    "03-domain-modeling.md#a-server-owned-field-must-have-a-value",

  // --- src/language/validators/structural.ts (M-T9.56 drain) --------------
  "loom.member-name-collision": "03-domain-modeling.md#aggregate",
  "loom.valueobject-recursive": "03-domain-modeling.md#valueobject",
  "loom.valueobject-contains-entity": "03-domain-modeling.md#valueobject",

  // --- src/language/validators/_shared.ts (M-T9.56 drain) -----------------
  "loom.aggregate-not-constructible": "03-domain-modeling.md#aggregate",
  "loom.provenanced-part-field": "20-observability-provenance.md#provenanced-fields",
  "loom.update-gate-suggestion": "03-domain-modeling.md#protected-and-stamped--who-changes-a-field",
  "loom.valueobject-no-required-field": "../migrations.md#how-ir-maps-to-tables",
  "loom.enum-value-never-set": "03-domain-modeling.md#enum",
  "loom.crud-hard-delete":
    "../scaffold-macros.md#crud-delete-under-softdeletable--loomcrud-hard-delete",
  "loom.id-target-not-identity": "04-type-system.md#x-id--cross-aggregate-references",

  // --- src/language/validators/types.ts (M-T9.56 drain) --------------------
  "loom.property-check-not-bool":
    "07-invariants-derived-functions.md#invariant--a-checked-predicate",
  "loom.derived-type-mismatch":
    "07-invariants-derived-functions.md#derived--a-computed-read-only-field",
  "loom.property-default-type-mismatch": "03-domain-modeling.md#fields-property",
  "loom.dunder-field-name": "03-domain-modeling.md#field-names-a-generated-runtime-reserves",

  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.member-not-callable": "05-expressions.md#member-access--calls",
  "loom.create-form-no-create":
    "16-ui-walker-primitives.md#the-form-family--createform-operationform-workflowform-destroyform",
  "loom.create-call-not-constructible":
    "06-behavior-and-statements.md#create--destroy--lifecycle-actions",
  "loom.create-call-missing-field":
    "06-behavior-and-statements.md#create--destroy--lifecycle-actions",
  "loom.abstract-aggregate-behavior":
    "08-inheritance-and-polymorphism.md#abstract-aggregate--the-base",
  "loom.polymorphic-id-ref-no-subtype":
    "08-inheritance-and-polymorphism.md#base-id-references--tph-only",
  "loom.polymorphic-id-ref-unsupported":
    "08-inheritance-and-polymorphism.md#base-id-references--tph-only",
  "loom.inherited-field-unprotected":
    "08-inheritance-and-polymorphism.md#extends--a-concrete-subtype",
  "loom.extends-cross-context": "08-inheritance-and-polymorphism.md#extends--a-concrete-subtype",
  "loom.extends-non-abstract": "08-inheritance-and-polymorphism.md#extends--a-concrete-subtype",
  "loom.extends-self": "08-inheritance-and-polymorphism.md#extends--a-concrete-subtype",
  "loom.es-tph-forced-own-table":
    "08-inheritance-and-polymorphism.md#inheritanceusing---the-storage-strategy",
  "loom.inheritance-shared-below-own":
    "08-inheritance-and-polymorphism.md#inheritanceusing---the-storage-strategy",
  "loom.inheritance-modifier-misplaced":
    "08-inheritance-and-polymorphism.md#inheritanceusing---the-storage-strategy",
  "loom.self-outside-capability":
    "11-capabilities-filters-stamps.md#self-id--self-reference-inside-a-capability",
  "loom.create-field-id-target": "04-type-system.md#x-id--cross-aggregate-references",
  "loom.create-name-conflict-workflow": "13-workflows.md#create--starters",
  "loom.create-args": "06-behavior-and-statements.md#create--destroy--lifecycle-actions",
  "loom.create-record-form": "06-behavior-and-statements.md#create--destroy--lifecycle-actions",

  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  "loom.valueobject-in-text-slot":
    "16-ui-walker-primitives.md#a-text-slot-renders-a-scalar-not-a-value-object",
  "loom.create-param-not-a-field":
    "06-behavior-and-statements.md#create--destroy--lifecycle-actions",
  "loom.create-param-overwritten":
    "06-behavior-and-statements.md#create--destroy--lifecycle-actions",
  "loom.create-param-required-omitted":
    "06-behavior-and-statements.md#create--destroy--lifecycle-actions",
  "loom.aggregate-test-context": "18-testing.md#test---an-in-process-unit-test",
  "loom.member-unresolved": "05-expressions.md#member-access--calls",
  "loom.member-through-id": "05-expressions.md#member-access--calls",
};
