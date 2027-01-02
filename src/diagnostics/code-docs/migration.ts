// The `migration` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `migration` message family owns (`../messages/migration.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  "loom.seed-duplicate-field": "23-domain-services-and-seeds.md#seed--declarative-first-boot-data",
  "loom.seed-foreign-aggregate":
    "23-domain-services-and-seeds.md#seed--declarative-first-boot-data",
  "loom.seed-gate-unsatisfiable": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-missing-field": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-server-field": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-unknown-field": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-abstract-aggregate": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-dataset-name-collision": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-not-constructible": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-eventsourced-no-create": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-raw-eventsourced": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-raw-document-shape": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",
  "loom.seed-tenant-owned-needs-raw": "23-domain-services-and-seeds.md#what-a-seed-row-may-not-be",

  // --- docs-root-relative (no language-reference chapter covers migrations) ---
  "loom.migration-destructive":
    "../migrations.md#destructive-changes--the---allow-destructive-gate",
  "loom.migration-rename-inferred":
    "../migrations.md#the-inferred-rename-announces-itself--loommigration-rename-inferred",
  "loom.migration-block-applied":
    "../migrations.md#a-spent-block-says-so--loommigration-block-applied",
  "loom.migration-sql-placement": "../migrations.md#data-migrations-m-t23",
  "loom.migration-expr-invalid": "../migrations.md#data-migrations-m-t23",
  "loom.migration-step-unknown-context":
    "../migrations.md#table-steps--renames-and-cross-context-moves",
  "loom.migration-step-target-missing":
    "../migrations.md#table-steps--renames-and-cross-context-moves",
  "loom.migration-step-ambiguous": "../migrations.md#table-steps--renames-and-cross-context-moves",
  "loom.migration-move-across-databases":
    "../migrations.md#table-steps--renames-and-cross-context-moves",
  "loom.migration-move-across-deployable-databases":
    "../migrations.md#table-steps--renames-and-cross-context-moves",
  "loom.migration-context-changes-database": "../migrations.md#databases-and-who-migrates-them",
  "loom.migration-fk-cycle": "../migrations.md#how-ir-maps-to-tables",
  "loom.migration-move-cycle": "../migrations.md#where-output-lands-and-boot-time-application",
  "loom.migration-chain-invalid":
    "../migrations.md#the-migration-chain--migrations-beside-the-source",
  "loom.diff-baseline-invalid": "../mcp.md#the-loom_-tool-catalog",
  "loom.migration-name-invalid": "../mcp.md#the-loom_-tool-catalog",
  "loom.migration-unique-on-existing-table":
    "../migrations.md#a-unique-index-on-a-populated-table--loommigration-unique-on-existing-table",
  "loom.migration-stored-json":
    "../migrations.md#data-stored-as-json-changes-like-a-column--loommigration-stored-json",
  "loom.migration-shared-table-rows":
    "../migrations.md#a-shared-tables-subtypes--loommigration-shared-table-rows",
  "loom.migration-rename-unmade":
    "../migrations.md#a-rename-one-migration-cannot-make--loommigration-rename-unmade",
  "loom.migration-row-security-on": "../tenancy.md#row-level-security--rowsecurity-on",
  "loom.migration-row-security-dropped": "../tenancy.md#row-level-security--rowsecurity-on",
  "loom.migration-contained-rows":
    "../migrations.md#a-contains-clause-that-changes--loommigration-contained-rows",
  "loom.migration-stored-event":
    "../migrations.md#a-stored-event-changes-only-compatibly--loommigration-stored-event",
  "loom.migration-projection-column-start": "../migrations.md#a-new-field-on-a-folded-projection",
  "loom.migration-sql-scope": "../migrations.md#data-migrations-m-t23",
  "loom.migration-projection-fill":
    "../migrations.md#a-new-folded-projection-states-its-initial-fill--loommigration-projection-fill",
  "loom.migration-enum-narrowed":
    "../migrations.md#an-enum-that-loses-a-member--loommigration-enum-narrowed",
  "loom.migration-enum-value-form": "../migrations.md#enum-value-renames--enumold---new",
  "loom.migration-enum-value-unknown": "../migrations.md#enum-value-renames--enumold---new",
  "loom.migration-enum-value-unmigrated": "../migrations.md#enum-value-renames--enumold---new",
  "loom.version-mismatch": "01-lexical-structure.md#language-version",
  "loom.version-missing": "01-lexical-structure.md#language-version",
  "loom.version-misplaced": "01-lexical-structure.md#language-version",
  "loom.version-repeated": "01-lexical-structure.md#language-version",
  "loom.version-not-root": "01-lexical-structure.md#language-version",
};
