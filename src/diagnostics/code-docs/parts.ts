// The `parts` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `parts` message family owns (`../messages/parts.ts`).

export const anchors: Readonly<Record<string, string>> = {
  "loom.containment-cycle": "03-domain-modeling.md#entity-parts--contains",
  "loom.containment-order-lost": "03-domain-modeling.md#entity-parts--contains",
  "loom.containment-optional-collection": "03-domain-modeling.md#entity-parts--contains",
  "loom.containment-required-unset": "03-domain-modeling.md#entity-parts--contains",
  "loom.containment-foreign-part": "04-type-system.md#x-id--cross-aggregate-references",
  "loom.entity-field-modifier": "03-domain-modeling.md#entity-parts--contains",
  "loom.entity-field-optional-collection": "04-type-system.md#collections--t",
  "loom.entity-part-param-unsupported": "03-domain-modeling.md#entity-parts--contains",
  "loom.part-operation-call": "06-behavior-and-statements.md#operations-of-a-part",
  "loom.part-operation-emit": "06-behavior-and-statements.md#operations-of-a-part",
  "loom.part-operation-event-sourced": "06-behavior-and-statements.md#operations-of-a-part",
  "loom.part-write-lost": "06-behavior-and-statements.md#assignment-----",
  "loom.part-get-placement": "06-behavior-and-statements.md#assignment-----",
  "loom.assign-to-derived": "06-behavior-and-statements.md#assignment-----",
  "loom.assign-to-local": "06-behavior-and-statements.md#assignment-----",
  "loom.assign-into-value-object": "06-behavior-and-statements.md#assignment-----",
  "loom.assign-to-stamped": "03-domain-modeling.md#protected-and-stamped--who-changes-a-field",
  "loom.assign-to-immutable": "03-domain-modeling.md#immutable--given-once",
  "loom.assign-to-id": "06-behavior-and-statements.md#assignment-----",
  "loom.assign-through-local": "06-behavior-and-statements.md#assignment-----",
  "loom.assign-type-mismatch": "06-behavior-and-statements.md#assignment-----",
  "loom.for-placement": "06-behavior-and-statements.md#for--a-loop-over-a-list",
  "loom.for-not-list": "06-behavior-and-statements.md#for--a-loop-over-a-list",
  "loom.for-changes-list": "06-behavior-and-statements.md#for--a-loop-over-a-list",
};
