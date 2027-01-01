// The `behavior` family of the code → docs-anchor map: the `loom.*` codes whose
// first segment the `behavior` message family owns (`../messages/behavior.ts`).
// `../code-docs.ts` merges every family into `CODE_DOCS_ANCHORS`, and
// `test/system/diagnostic-catalog.test.ts` fails on a code filed under the
// wrong family.

export const anchors: Readonly<Record<string, string>> = {
  "loom.callable-modifier-not-allowed-here":
    "06-behavior-and-statements.md#the-callable-modifier-surface",

  // --- src/language/validators/_shared.ts (M-T9.56 drain) -----------------
  "loom.bare-aggregate-in-type": "04-type-system.md#x-id--cross-aggregate-references",

  // --- src/language/validators/statements.ts (M-T9.56 drain) ---------------
  "loom.when-not-bool":
    "06-behavior-and-statements.md#guards--requires-403-vs-when-409-vs-precondition-422",
  "loom.operation-call-placement": "06-behavior-and-statements.md#a-called-operations-gates",
  "loom.called-operation-gate-invalid": "06-behavior-and-statements.md#a-called-operations-gates",
  "loom.called-operation-gate-refuses": "06-behavior-and-statements.md#a-called-operations-gates",
  "loom.called-operation-gate-not-in-can":
    "06-behavior-and-statements.md#a-called-operations-gates",
  "loom.loop-gate-not-implied":
    "06-behavior-and-statements.md#a-loop-over-a-read-that-the-gate-does-not-cover",
  "loom.when-private-operation":
    "06-behavior-and-statements.md#guards--requires-403-vs-when-409-vs-precondition-422",
  "loom.operation-patch": "06-behavior-and-statements.md#operation--a-mutating-method",
  "loom.operation-self-call": "06-behavior-and-statements.md#operation--a-mutating-method",
  "loom.bare-statement-invalid": "06-behavior-and-statements.md#assignment-----",
  "loom.can-receiver": "05-expressions.md#can--the-permission-query",
  "loom.can-operation": "05-expressions.md#can--the-permission-query",
  "loom.can-args": "05-expressions.md#can--the-permission-query",
  "loom.handler-one-record": "03-domain-modeling.md#commandhandler--queryhandler",
  "loom.can-write-scope": "05-expressions.md#can--the-permission-query",
  "loom.handler-foreign-answer": "03-domain-modeling.md#commandhandler--queryhandler",
  "loom.handler-unreachable": "03-domain-modeling.md#commandhandler--queryhandler",
  "loom.handler-duplicate": "03-domain-modeling.md#commandhandler--queryhandler",
  "loom.return-error": "06-behavior-and-statements.md#fail--the-declared-error",
  "loom.return-type-mismatch": "06-behavior-and-statements.md#return--the-exception-less-outcome",
  "loom.return-missing": "06-behavior-and-statements.md#return--the-exception-less-outcome",
  "loom.fail-not-error": "06-behavior-and-statements.md#fail--the-declared-error",
  "loom.fail-undeclared": "06-behavior-and-statements.md#fail--the-declared-error",
  "loom.fail-unreachable": "06-behavior-and-statements.md#fail--the-declared-error",
  "loom.handler-return-untyped":
    "06-behavior-and-statements.md#handler-bodies--commandhandler--queryhandler",
  "loom.handler-return-not-last":
    "06-behavior-and-statements.md#return--the-exception-less-outcome",
  "loom.unhandled-result": "06-behavior-and-statements.md#return--the-exception-less-outcome",
  "loom.function-return-type-mismatch":
    "07-invariants-derived-functions.md#function--a-pure-helper",
  "loom.function-block-impure": "07-invariants-derived-functions.md#function--a-pure-helper",
  "loom.when-reads-caller":
    "06-behavior-and-statements.md#guards--requires-403-vs-when-409-vs-precondition-422",
  "loom.when-references-op-param":
    "06-behavior-and-statements.md#when-also-auto-exposes-get-idcan_op",
  "loom.if-not-bool": "06-behavior-and-statements.md#if--the-boolean-branch",
  "loom.if-let-placement": "06-behavior-and-statements.md#if-let--workflow-bodies-only",
  "loom.unmapped-error-status":
    "09-payloads-and-unions.md#error--httpstatus--exception-less-problemdetails",
  "loom.ignoring-clause-placement":
    "10-repositories-and-queries.md#ignoring--capability-filter-bypass",
  "loom.statement-in-lambda": "05-expressions.md#lambdas",
  "loom.statement-receiver": "06-behavior-and-statements.md#call-statements",
  "loom.ignoring-read-after-write": "../tenancy.md#ignoring-and-the-tenant-filter",
  "loom.ignoring-create-missing-field":
    "../capabilities.md#ignoring-on-a-create--keep-imported-values",
  "loom.ignoring-create-tenant": "../capabilities.md#ignoring-on-a-create--keep-imported-values",
  "loom.ignoring-create-no-stamp": "../capabilities.md#ignoring-on-a-create--keep-imported-values",
  "loom.ignoring-create-event-log": "../capabilities.md#ignoring-on-a-create--keep-imported-values",
  "loom.ignoring-send": "../capabilities.md#ignoring-on-a-create--keep-imported-values",
  "loom.handler-unrecognised-statement": "13-workflows.md#body-vocabulary",
  "loom.handler-starts-workflow":
    "06-behavior-and-statements.md#handler-bodies--commandhandler--queryhandler",
  "loom.handler-unknown-name":
    "06-behavior-and-statements.md#handler-bodies--commandhandler--queryhandler",

  // --- src/language/validators/traceability.ts (M-T9.56 drain) ------------
  "loom.throw-kind-outside-tothrow": "18-testing.md#tothrow--the-throw-assertion",
  "loom.throw-kind-integration-unsupported": "18-testing.md#tothrow--the-throw-assertion",
  "loom.domain-service-foreign-aggregate":
    "23-domain-services-and-seeds.md#the-no-infra-contract-phase-⑦-ir-validator",
  "loom.domain-service-no-principal":
    "23-domain-services-and-seeds.md#the-no-infra-contract-phase-⑦-ir-validator",
  "loom.domain-service-no-emit":
    "23-domain-services-and-seeds.md#the-no-infra-contract-phase-⑦-ir-validator",
  "loom.domain-service-changes-aggregate":
    "23-domain-services-and-seeds.md#the-no-infra-contract-phase-⑦-ir-validator",
  "loom.domain-service-no-mutation":
    "23-domain-services-and-seeds.md#the-no-infra-contract-phase-⑦-ir-validator",
  "loom.domain-service-no-workflow-start":
    "23-domain-services-and-seeds.md#the-no-infra-contract-phase-⑦-ir-validator",
  "loom.domain-service-single-aggregate":
    "23-domain-services-and-seeds.md#the-no-infra-contract-phase-⑦-ir-validator",
  "loom.unused-use": "../page-metamodel.md#calling-an-api-operation",
  "loom.unused-let": "06-behavior-and-statements.md#let--emit",
};
