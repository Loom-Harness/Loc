// The `testing` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `testing` message family owns (`../messages/testing.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.cached-subject-invalid": "18-testing.md#cache-status--tobecached",
  // --- src/language/validators/match.ts (M-T9.56 drain) --------------------
  "loom.matcher-type-mismatch": "18-testing.md#matchers--the-expectactualmatcher-vocabulary",
  "loom.matcher-arity": "18-testing.md#matchers--the-expectactualmatcher-vocabulary",
  "loom.expect-requires-matcher": "18-testing.md#matchers--the-expectactualmatcher-vocabulary",
  "loom.matcher-e2e-only": "18-testing.md#matchers--the-expectactualmatcher-vocabulary",
  "loom.tothrow-arity": "18-testing.md#tothrow--the-throw-assertion",
  "loom.not-throw-invalid": "18-testing.md#tothrow--the-throw-assertion",
  "loom.tothrow-status-not-int": "18-testing.md#tothrow--the-throw-assertion",

  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.not-found-placement": "06-behavior-and-statements.md#notfound--the-not-found-answer",
  "loom.not-found-unreachable": "06-behavior-and-statements.md#notfound--the-not-found-answer",
  "loom.context-filter-no-principal":
    "11-capabilities-filters-stamps.md#filter-expr--a-predicate-and-ed-into-every-read",

  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  "loom.requirement-property-unknown": "19-requirements-traceability.md#requirement",
  "loom.language-term-property-unknown": "24-language-dictionary.md#term",
  "loom.language-term-duplicate": "24-language-dictionary.md#term",
  "loom.language-term-value-invalid": "24-language-dictionary.md#term",
  "loom.requirement-property-duplicate": "19-requirements-traceability.md#requirement",
  "loom.requirement-property-missing": "19-requirements-traceability.md#requirement",
  "loom.requirement-type-invalid": "19-requirements-traceability.md#requirement",
  "loom.requirement-status-invalid": "19-requirements-traceability.md#requirement",
  "loom.requirement-title-not-string": "19-requirements-traceability.md#requirement",
  "loom.requirement-priority-not-int": "19-requirements-traceability.md#requirement",
  "loom.requirement-parent-cycle": "19-requirements-traceability.md#relations-summary",
  "loom.requirement-value-invalid": "19-requirements-traceability.md#requirement",
  "loom.test-verifies-without-expect": "19-requirements-traceability.md#verifies-from-tests",
  "loom.requirement-target-ambiguous":
    "19-requirements-traceability.md#code-references-entitles--covers",
  "loom.test-statement-invalid": "18-testing.md#test---an-in-process-unit-test",
  "loom.test-redundant-for": "18-testing.md#test---an-in-process-unit-test",
  "loom.test-principal-placement": "18-testing.md#running-as-a-principal",
  "loom.test-principal-value": "18-testing.md#running-as-a-principal",
  "loom.test-principal-duplicate-claim": "18-testing.md#running-as-a-principal",
  "loom.test-principal-no-user": "18-testing.md#running-as-a-principal",
  "loom.test-principal-unknown-claim": "18-testing.md#running-as-a-principal",
  "loom.test-principal-claim-type": "18-testing.md#running-as-a-principal",
  "loom.test-duration-verb": "18-testing.md#advance--moving-time",
  "loom.locator-matcher-receiver":
    "18-testing.md#test-e2e--against-deployable--a-live-end-to-end-test",
  "loom.test-throw-not-a-call": "18-testing.md#tothrow--the-throw-assertion",
  "loom.test-throw-returned-error": "18-testing.md#tothrow--the-throw-assertion",
  "loom.test-throw-unsupported": "18-testing.md#tothrow--the-throw-assertion",
  "loom.unit-absent-invalid": "18-testing.md#absence--tobenull--tobeabsent",
};
